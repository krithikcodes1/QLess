import bcrypt from "bcrypt";
import { rateLimit } from "express-rate-limit";
import { revokeAccess } from "./invitations.ts";
import { beginEnrollment, confirmEnrollment } from "./mfa.ts";
import type { Router } from "express";
import type { Server } from "socket.io";
import { randomUUID } from "node:crypto";
import { z, id, login } from "@qless/shared";
import {
  SESSION_SECONDS,
  authenticate,
  cookie,
  createSessionRecord,
  current,
  staff,
  tenantFilter,
  tenantOf,
  type Config,
} from "./auth.ts";
import { audit, db, ensure, transaction } from "./db.ts";
import { getMetricsSummary, logEvent } from "./infra.ts";
import { processProviderWebhook } from "./paymentAdapter.ts";

export function mountReadinessRoutes(api: Router, cfg: Config, io: Server) {
  // 1. Observability metrics
  api.get("/health/metrics", async (req, res) => {
    const u = await authenticate(req.headers.cookie, cfg);
    ensure(u && (u.role === "admin" || u.role === "superadmin"), "FORBIDDEN", 403);
    res.json(getMetricsSummary());
  });

  // 2. Provider-agnostic webhook + Admin Reconciliation
  const webhookSchema = z.strictObject({
    eventId: z.string().min(3).max(100),
    intentId: z.string().min(3).max(100),
    amount: z.int().positive(),
    status: z.enum(["paid", "failed", "refunded", "disputed"]),
    provider: z.string().optional(),
  });

  api.post("/payments/webhook", async (req, res) => {
    const parsed = webhookSchema.parse(req.body);
    const sig = String(
      req.headers["x-razorpay-signature"] ||
        req.headers["x-qless-signature"] ||
        "",
    );
    const result = await processProviderWebhook(
      cfg,
      parsed,
      sig,
      JSON.stringify(req.body),
    );
    if (!result.ok) {
      logEvent("warn", "payment_webhook_rejected", {
        reason: result.error,
      });
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json(result);
  });

  api.get("/admin/reconciliation", async (req, res) => {
    const u = await current(req, cfg, "admin");
    const tId = tenantOf(u);
    const events = await db()
      .paymentEvents.find(tenantFilter(tId))
      .sort({ at: -1 })
      .limit(100)
      .toArray();
    const unmatchedCount = events.filter((e) => !e.matched && !e.resolved).length;
    res.json({ events, unmatchedCount });
  });

  api.post("/admin/reconciliation/:eventId/resolve", async (req, res) => {
    const u = await current(req, cfg, "admin");
    const note = z.string().trim().min(3).max(240).parse(req.body?.note);
    const tId = tenantOf(u);
    const updated = await db().paymentEvents.findOneAndUpdate(
      { _id: String(req.params.eventId), ...tenantFilter(tId) },
      { $set: { resolved: true, resolutionNote: note } },
      { returnDocument: "after" },
    );
    ensure(updated, "EVENT_NOT_FOUND", 404);
    res.json(updated);
  });

  // 3. Multi-university Tenancy
  async function ensureDefaultTenant() {
    const existing = await db().tenants.findOne({ _id: "main" });
    if (!existing) {
      await db()
        .tenants.insertOne({
          _id: "main",
          name: "Main Campus University",
          slug: "main",
          status: "active",
          timezone: "Asia/Kolkata",
          allowedDomains: [cfg.domain],
          walletEnabled: true,
          createdAt: Date.now(),
        })
        .catch(() => {});
    }
  }

  api.get("/tenants", async (_req, res) => {
    await ensureDefaultTenant();
    const list = await db().tenants.find({}).sort({ createdAt: 1 }).toArray();
    res.json(list);
  });

  api.post("/tenants", async (req, res) => {
    const u = await current(req, cfg);
    ensure(u.role === "superadmin" || u.role === "admin", "FORBIDDEN", 403);
    const input = z
      .strictObject({
        name: z.string().trim().min(2).max(80),
        slug: z.string().trim().toLowerCase().regex(/^[a-z0-9-]{2,32}$/),
        allowedDomains: z.array(z.string().trim().min(3)).min(1),
        walletEnabled: z.boolean().default(false),
      })
      .parse(req.body);

    const existing = await db().tenants.findOne({ slug: input.slug });
    ensure(!existing, "TENANT_EXISTS", 409);

    const tenant = {
      _id: input.slug,
      name: input.name,
      slug: input.slug,
      status: "active" as const,
      timezone: "Asia/Kolkata",
      allowedDomains: input.allowedDomains,
      walletEnabled: input.walletEnabled,
      createdAt: Date.now(),
    };
    await db().tenants.insertOne(tenant);
    res.status(201).json(tenant);
  });

  // Strictly tenant-scoped shop and order views
  api.get("/tenant/shops", async (req, res) => {
    const u = await authenticate(req.headers.cookie, cfg);
    const tId = u
      ? tenantOf(u)
      : String(req.headers["x-tenant-id"] || "main");
    const list = await db()
      .shops.find(tenantFilter(tId), {
        projection: { name: 1, code: 1, openMinute: 1, closeMinute: 1, paused: 1, suspended: 1 },
      })
      .toArray();
    res.json(list);
  });

  api.get("/tenant/orders", async (req, res) => {
    const u = await current(req, cfg);
    const tId = tenantOf(u);
    // Order documents inherit campus membership from the shop.
    const shopIds = await db().shops.distinct("_id", tenantFilter(tId));
    const orders = await db()
      .orders.find({
        shopId: { $in: shopIds },
        ...(u.role === "admin" ? {} : { customerId: u._id }),
      })
      .sort({ createdAt: -1 })
      .limit(50)
      .toArray();
    res.json(orders);
  });

  // 4. Session Management, Admin MFA & Staff Offboarding
  api.get("/auth/sessions", async (req, res) => {
    const u = await current(req, cfg);
    const list = await db()
      .sessions.find({
        userId: u._id,
        revoked: { $ne: true },
        createdAt: { $gt: Date.now() - SESSION_SECONDS * 1000 },
      })
      .sort({ lastSeen: -1 })
      .toArray();
    res.json(list);
  });

  api.delete("/auth/sessions/:sessionId", async (req, res) => {
    const u = await current(req, cfg);
    const resDel = await db().sessions.updateOne(
      { _id: String(req.params.sessionId), userId: u._id },
      { $set: { revoked: true } },
    );
    ensure(resDel.matchedCount, "SESSION_NOT_FOUND", 404);
    io.in("user:" + u._id).disconnectSockets();
    res.json({ ok: true });
  });

  const mfaLimit = rateLimit({ windowMs: 60000, limit: 10 });
  api.post("/auth/mfa/setup", mfaLimit, async (req, res) => {
    const u = await current(req, cfg);
    const password = login.shape.password.parse(req.body?.password);
    ensure(await bcrypt.compare(password, u.passwordHash), "BAD_CREDENTIALS", 401);
    res.json(await beginEnrollment(u, cfg.mfaKey));
  });

  api.post("/auth/mfa/verify", mfaLimit, async (req, res) => {
    const u = await current(req, cfg);
    const code = z.string().regex(/^\d{6}$/).parse(req.body?.code);
    const updated = await confirmEnrollment(u, code, cfg.mfaKey);
    io.in("user:" + u._id).disconnectSockets();
    const sid = await createSessionRecord(updated, req);
    res.setHeader("Set-Cookie", cookie(cfg, updated, sid, true)).json({ mfaEnabled: true });
  });

  api.post("/admin/users/:userId/deactivate", async (req, res) => {
    const adminUser = await current(req, cfg, "admin");
    const targetId = String(req.params.userId);
    ensure(targetId !== adminUser._id, "CANNOT_DEACTIVATE_SELF", 400);
    const target = await db().users.findOne({
      _id: targetId,
      role: { $ne: "superadmin" },
      ...tenantFilter(tenantOf(adminUser)),
    });
    ensure(target, "USER_NOT_FOUND", 404);

    await transaction(async (session) => {
      await db().users.updateOne(
        { _id: targetId },
        { $set: { active: false }, $inc: { version: 1 } },
        { session },
      );
      await revokeAccess(targetId,session);
      await audit(
        "campus",
        adminUser._id,
        "USER_DEACTIVATED",
        { targetId },
        session,
      );
    });
    io.in("user:" + targetId).disconnectSockets();
    res.json({ ok: true, deactivatedUserId: targetId });
  });

  // 5. Scheduler Calibration Telemetry (predicted vs actual ready-time error)
  api.get("/shops/:shopId/calibration", async (req, res) => {
    const u = await current(req, cfg);
    const shop = await db().shops.findOne({ _id: id.parse(req.params.shopId) });
    ensure(shop, "SHOP_NOT_FOUND", 404);
    staff(shop, u);

    const readyOrders = await db()
      .orders.find({
        shopId: shop._id,
        readyAt: { $exists: true },
      })
      .sort({ createdAt: -1 })
      .limit(100)
      .toArray();

    const errorsMin: number[] = [];
    for (const o of readyOrders) {
      if (!o.readyAt) continue;
      // Compare actual ready time against booked deadline (or createdAt + estimated prep)
      const predictedAt = o.createdAt + (o.weight / Math.max(1, shop.throughput / 10)) * 60000;
      errorsMin.push(Math.abs(o.readyAt - predictedAt) / 60000);
    }
    errorsMin.sort((a, b) => a - b);
    const medianErrorMin = errorsMin.length
      ? Number(errorsMin[Math.floor(errorsMin.length * 0.5)].toFixed(2))
      : 0;
    const p95ErrorMin = errorsMin.length
      ? Number(errorsMin[Math.min(errorsMin.length - 1, Math.floor(errorsMin.length * 0.95))].toFixed(2))
      : 0;

    res.json({
      shopId: shop._id,
      sampleCount: errorsMin.length,
      medianAbsErrorMinutes: medianErrorMin,
      p95AbsErrorMinutes: p95ErrorMin,
      configuredThroughput: shop.throughput,
    });
  });

  // 6. Customer Support Tickets
  api.post("/support/tickets", async (req, res) => {
    const u = await current(req, cfg);
    const input = z
      .strictObject({
        category: z.enum(["refund", "order", "account", "other"]),
        subject: z.string().trim().min(3).max(120),
        description: z.string().trim().min(5).max(1000),
        token: z.string().trim().max(24).optional(),
      })
      .parse(req.body);

    const ticket = {
      _id: randomUUID(),
      tenantId: tenantOf(u),
      userId: u._id,
      ...(input.token ? { token: input.token } : {}),
      category: input.category,
      subject: input.subject,
      description: input.description,
      status: "open" as const,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await db().tickets.insertOne(ticket);
    res.status(201).json(ticket);
  });

  api.get("/support/tickets", async (req, res) => {
    const u = await current(req, cfg);
    const tId = tenantOf(u);
    const query =
      u.role === "admin"
        ? tenantFilter(tId)
        : { ...tenantFilter(tId), userId: u._id };
    const tickets = await db()
      .tickets.find(query, { projection: { userEmail: 0 } })
      .sort({ createdAt: -1 })
      .limit(50)
      .toArray();
    res.json(tickets);
  });

  api.patch("/support/tickets/:ticketId", async (req, res) => {
    const u = await current(req, cfg, "admin");
    const input = z
      .strictObject({
        status: z.enum(["open", "in_review", "resolved"]),
        resolution: z.string().trim().max(500).optional(),
      })
      .parse(req.body);
    const updated = await db().tickets.findOneAndUpdate(
      { _id: String(req.params.ticketId), ...tenantFilter(tenantOf(u)) },
      { $set: { ...input, updatedAt: Date.now() } },
      { returnDocument: "after", projection: { userEmail: 0 } },
    );
    ensure(updated, "TICKET_NOT_FOUND", 404);
    res.json(updated);
  });
}
