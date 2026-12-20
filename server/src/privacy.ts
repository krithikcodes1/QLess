import { randomUUID } from "node:crypto";
import bcrypt from "bcrypt";
import type { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { id, login, z } from "@qless/shared";
import { current, SESSION_SECONDS, tenantOf, type Config } from "./auth.ts";
import {
  db,
  ensure,
  transaction,
  type DeletionRequest,
  type Session,
} from "./db.ts";
import { consumeAuthenticator } from "./mfa.ts";

export async function expirePrivateData(now = Date.now()) {
  const d = db();
  await d.sessions.deleteMany({
    createdAt: { $lte: now - SESSION_SECONDS * 1000 },
  });
  await d.users.updateMany(
    { "pendingMfa.expires": { $lte: now } },
    { $unset: { pendingMfa: "" } },
  );
}

async function recordDecision(
  request: DeletionRequest,
  actor: string,
  session: Session,
) {
  await db().audit.insertOne(
    {
      _id: randomUUID(),
      tenantId: request.tenantId,
      shopId: "campus",
      actor,
      action: "DELETION_" + request.status.toUpperCase(),
      at: request.updatedAt,
      detail: { requestId: request._id },
    },
    { session },
  );
}

// Requests record a review decision. They never erase accounts or financial history.
export function privacyRoutes(api: Router, cfg: Config) {
  const path = "/privacy/deletions";
  const limit = rateLimit({ windowMs: 60000, limit: 8 });
  api.get(path, async (req, res) => {
    const user = await current(req, cfg);
    res.json(
      await db().deletions.findOne(
        { tenantId: tenantOf(user), userId: user._id },
        { sort: { createdAt: -1 } },
      ),
    );
  });

  api.post(path, limit, async (req, res) => {
    const user = await current(req, cfg);
    const input = z
      .strictObject({
        password: login.shape.password,
        mfaCode: z
          .string()
          .regex(/^\d{6}$/)
          .optional(),
      })
      .parse(req.body);
    ensure(
      await bcrypt.compare(input.password, user.passwordHash),
      "BAD_CREDENTIALS",
      401,
    );
    if (user.mfaEnabled)
      await consumeAuthenticator(user, input.mfaCode ?? "", cfg.mfaKey);
    const now = Date.now();
    const request: DeletionRequest = {
      _id: randomUUID(),
      tenantId: tenantOf(user),
      userId: user._id,
      status: "pending",
      createdAt: now,
      updatedAt: now,
    };
    await transaction(async (session) => {
      await db().deletions.insertOne(request, { session });
      await recordDecision(request, user._id, session);
    });
    res.status(201).json(request);
  });

  api.delete(path + "/:id", async (req, res) => {
    const user = await current(req, cfg);
    await transaction(async (session) => {
      const request = await db().deletions.findOneAndUpdate(
        {
          _id: id.parse(req.params.id),
          userId: user._id,
          tenantId: tenantOf(user),
          status: "pending",
        },
        { $set: { status: "withdrawn", updatedAt: Date.now() } },
        { session, returnDocument: "after" },
      );
      ensure(request, "REQUEST_UNAVAILABLE", 404);
      await recordDecision(request, user._id, session);
    });
    res.sendStatus(204);
  });

  api.get("/admin" + path, async (req, res) => {
    const admin = await current(req, cfg, "admin");
    res.json(
      await db()
        .deletions.find({
          tenantId: tenantOf(admin),
          userId: { $ne: admin._id },
          status: { $in: ["pending", "reviewing"] },
        })
        .sort({ createdAt: 1 })
        .limit(50)
        .toArray(),
    );
  });

  api.patch("/admin" + path + "/:id", async (req, res) => {
    const admin = await current(req, cfg, "admin");
    const input = z
      .discriminatedUnion("status", [
        z.strictObject({ status: z.literal("reviewing") }),
        z.strictObject({
          status: z.literal("closed"),
          outcome: z.string().trim().min(10).max(500),
        }),
      ])
      .parse(req.body);
    const result = await transaction(async (session) => {
      const request = await db().deletions.findOneAndUpdate(
        {
          _id: id.parse(req.params.id),
          tenantId: tenantOf(admin),
          userId: { $ne: admin._id },
          status: input.status === "closed" ? "reviewing" : "pending",
        },
        { $set: { ...input, updatedAt: Date.now() } },
        { session, returnDocument: "after" },
      );
      ensure(request, "REQUEST_UNAVAILABLE", 404);
      await recordDecision(request, admin._id, session);
      return request;
    });
    res.json(result);
  });
}
