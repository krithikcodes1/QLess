import type { Router } from "express";
import { type Server } from "socket.io";
import { randomUUID } from "node:crypto";
import { type Shop, id, z, midnight, day } from "@qless/shared";
import { invite, revokeAccess } from "./invitations.ts";
import { current, staff, tenantFilter, tenantOf, type Config } from "./auth.ts";
import { db, transaction, lockShop, ensure, audit } from "./db.ts";
import { availability } from "./scheduling.ts";
const initial = {
  _id: "main",
  name: "Main campus",
  dailyLimit: 100000,
  balanceLimit: 200000,
};
const mean = (a: number[]) =>
  a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
async function metrics(s: Shop, from: number) {
  const d = db();
  const all = await d.orders
    .find({ shopId: s._id, createdAt: { $gte: from } })
    .toArray();
  const active = all.filter((o) => o.status !== "CANCELLED_BY_STAFF");
  const ready = active.filter((o) => o.readyAt);
  const durations = active.flatMap((o) =>
    o.status === "COLLECTED" && o.arrivedAt
      ? [o.history.at(-1)!.at - o.arrivedAt]
      : [],
  );
  const events = all
    .flatMap((o) =>
      o.arrivedAt
        ? [
            [o.arrivedAt, 1],
            [
              ["COLLECTED", "EXPIRED", "CANCELLED_BY_STAFF"].includes(o.status)
                ? o.history.at(-1)!.at
                : Date.now(),
              -1,
            ],
          ]
        : [],
    )
    .sort((a, b) => a[0] - b[0]);
  let peak = 0,
    people = 0;
  for (const [, delta] of events) {
    people += delta;
    peak = Math.max(people, peak);
  }
  const sold = new Map<string, number>();
  for (const o of active)
    for (const i of o.items)
      sold.set(i.name, (sold.get(i.name) ?? 0) + i.quantity);
  const slots = await availability(s, Date.now());
  const refunds = all.flatMap((o) =>
    (o.refunds ?? []).map((r) => ({ ...r, orderId: o._id, token: o.token })),
  );
  const holds = await d.intents.countDocuments({
    shopId: s._id,
    state: "EXPIRED",
    expiresAt: { $gte: from },
  });
  const refused = await d.audit.countDocuments({
    shopId: s._id,
    action: "REFUSED",
    at: { $gte: from },
  });
  return {
    id: s._id,
    name: s.name,
    suspended: !!s.suspended,
    orders: active.length,
    net: active.reduce((n, o) => n + o.totalPaise, 0),
    next: slots[0],
    holds,
    refused,
    refunds,
    refunded: refunds.reduce((n, r) => n + r.amount, 0),
    active: new Set(
      active
        .filter((o) => ["ACCEPTED", "PREPARING", "READY"].includes(o.status))
        .map((o) => o.customerId),
    ).size,
    onTime: ready.length
      ? Math.round(
          (100 * ready.filter((o) => o.readyAt! <= o.deadline).length) /
            ready.length,
        )
      : null,
    meanWait: mean(durations),
    peak: events.length ? peak : null,
    top: [...sold].sort((a, b) => b[1] - a[1]).slice(0, 5),
  };
}
export function operations(api: Router, cfg: Config, io: Server) {
  api.get("/popular", async (_req, res) => {
    const cutoff = midnight(Date.now()) - 6 * day;
    const data = await db()
      .orders.aggregate([
        {
          $match: {
            createdAt: { $gte: cutoff },
            status: { $in: ["READY", "COLLECTED"] },
          },
        },
        { $unwind: "$items" },
        { $group: { _id: "$items.itemId", sold: { $sum: "$items.quantity" } } },
        { $sort: { sold: -1 } },
        { $limit: 15 },
      ])
      .toArray();
    res.json(data);
  });
  api.get("/campus", async (_req, res) => {
    res.json((await db().campus.findOne({ _id: "main" })) ?? initial);
  });
  api.patch("/admin/settings", async (req, res) => {
    const u = await current(req, cfg, "admin");
    const fields = z
      .strictObject({
        name: z.string().trim().min(1).max(60),
        balanceLimit: z.int().positive().max(10000000),
        dailyLimit: z.int().positive().max(10000000),
      })
      .parse(req.body);
    await transaction(async (session) => {
      await db().campus.updateOne(
        { _id: "main" },
        { $set: fields },
        { upsert: true, session },
      );
      await audit("campus", u._id, "SETTINGS", fields, session);
    });
    res.json(fields);
  });
  api.get("/admin/people", async (req, res) => {
    const admin = await current(req, cfg, "admin");
    res.json(
      await db()
        .users.find(
          {
            ...tenantFilter(tenantOf(admin)),
            active: { $ne: false },
            role: { $ne: "superadmin" },
          },
          { projection: { email: 1, registerNo: 1, role: 1 } },
        )
        .sort({ email: 1 })
        .toArray(),
    );
  });
  api.patch("/admin/people/:id", async (req, res) => {
    const admin = await current(req, cfg, "admin"),
      userId = id.parse(req.params.id);
    ensure(userId !== admin._id, "SELF_EDIT_DISABLED");
    const role = z.enum(["student", "counter", "admin"]).parse(req.body.role);
    const result = await transaction(async (session) => {
      const target = await db().users.findOne(
        {
          _id: userId,
          ...tenantFilter(tenantOf(admin)),
          active: { $ne: false },
          role: { $ne: "superadmin" },
        },
        { session },
      );
      ensure(target, "NO_ACCOUNT", 404);
      if (role !== "student") return invite(admin, target, { role }, session);
      ensure(
        target.role === "counter" || target.role === "admin",
        "NO_ROLE_TO_REMOVE",
      );
      await db().users.updateOne(
        { _id: userId },
        { $set: { role }, $inc: { version: 1 } },
        { session },
      );
      await revokeAccess(userId, session);
      await audit(
        "campus",
        admin._id,
        "ROLE_REMOVED",
        { userId, previous: target.role },
        session,
      );
      return { role };
    });
    if (role === "student") io.in("user:" + userId).disconnectSockets();
    res.status(role === "student" ? 200 : 201).json(result);
  });
  api.get("/shops/:shopId/staff", async (req, res) => {
    const u = await current(req, cfg),
      s = await db().shops.findOne({ _id: id.parse(req.params.shopId) });
    ensure(s, "NO_SHOP", 404);
    staff(s, u, true);
    res.json(
      await db()
        .users.find(
          { ...tenantFilter(tenantOf(u)), _id: { $in: s.kitchen } },
          { projection: { email: 1 } },
        )
        .toArray(),
    );
  });
  api.delete("/shops/:shopId/staff/:member", async (req, res) => {
    const u = await current(req, cfg),
      member = id.parse(req.params.member);
    await transaction(async (session) => {
      const s = await lockShop(id.parse(req.params.shopId), session);
      staff(s, u, true);
      ensure(
        s.kitchen.includes(member) && s.ownerId !== member,
        "NOT_KITCHEN_STAFF",
        404,
      );
      const removed = await db().users.updateOne(
        { _id: member, ...tenantFilter(tenantOf(u)) },
        { $inc: { version: 1 } },
        { session },
      );
      ensure(removed.matchedCount, "USER_NOT_FOUND", 404);
      await db().sessions.updateMany(
        { userId: member },
        { $set: { revoked: true } },
        { session },
      );
      await db().invitations.deleteMany(
        { scope: s._id, recipientId: member },
        { session },
      );
      await db().shops.updateOne(
        { _id: s._id },
        { $pull: { kitchen: member } },
        { session },
      );
      await audit(s._id, u._id, "REMOVE_STAFF", { member }, session);
    });
    io.in("user:" + member).disconnectSockets();
    res.json({ member });
  });
  api.post("/shop-requests", async (req, res) => {
    const u = await current(req, cfg, "student");
    const name = z.string().trim().min(1).max(80).parse(req.body.name);
    await db().requests.updateOne(
      { _id: u._id },
      { $set: { tenantId: tenantOf(u), ownerId: u._id, name, at: Date.now() } },
      { upsert: true },
    );
    res.json({ name });
  });
  api.get("/admin/requests", async (req, res) => {
    const admin = await current(req, cfg, "admin");
    res.json(
      await db()
        .requests.find(tenantFilter(tenantOf(admin)))
        .toArray(),
    );
  });
  api.post("/admin/requests/:id", async (req, res) => {
    const admin = await current(req, cfg, "admin"),
      requestId = id.parse(req.params.id);
    const code = z
      .union([z.literal("reject"), z.string().regex(/^[A-Z]{2,6}$/)])
      .parse(req.body.code);
    await transaction(async (session) => {
      const r = await db().requests.findOneAndDelete(
        { _id: requestId, ...tenantFilter(tenantOf(admin)) },
        { session },
      );
      ensure(r, "NO_REQUEST", 404);
      if (code !== "reject") {
        const applicant = await db().users.findOne(
          { _id: r.ownerId },
          { session },
        );
        ensure(!(await db().shops.findOne({ code }, { session })), "DUPLICATE");
        const draft: Shop = {
          tenantId: tenantOf(admin),
          _id: randomUUID(),
          code,
          name: r.name,
          ownerId: r.ownerId,
          staffCount: 1,
          kitchen: [],
          openMinute: 480,
          closeMinute: 1080,
          ordersPerSlot: 10,
          averageBasketWeight: 4,
          minThroughput: 2,
          maxThroughput: 200,
          throughput: 40,
          revision: 0,
          paused: true,
          reductions: {},
          boosts: {},
          learningSince: Date.now(),
        };
        await invite(
          admin,
          applicant,
          { role: "owner", draft, shopName: draft.name },
          session,
        );
      }
      await audit(
        "campus",
        admin._id,
        "APPLICATION",
        { requestId, code },
        session,
      );
    });
    io.emit("shops:changed");
    res.json({ code });
  });
  api.patch("/admin/shops/:id", async (req, res) => {
    const admin = await current(req, cfg, "admin");
    const input = z
      .strictObject({
        suspended: z.boolean(),
        reason: z.string().trim().min(1).max(200),
      })
      .parse(req.body);
    const shopId = id.parse(req.params.id);
    await transaction(async (session) => {
      staff(await lockShop(shopId, session), admin, true);
      await db().shops.updateOne(
        { _id: shopId },
        { $set: { suspended: input.suspended, paused: true } },
        { session },
      );
      await audit(shopId, admin._id, "SUSPENSION", input, session);
    });
    io.emit("slot:update", { shopId });
    res.json(input);
  });
  api.post("/orders/:id/arrival", async (req, res) => {
    const u = await current(req, cfg);
    const r = await db().orders.updateOne(
      {
        _id: id.parse(req.params.id),
        customerId: u._id,
        arrivedAt: { $exists: false },
        status: { $in: ["ACCEPTED", "PREPARING", "READY"] },
      },
      { $set: { arrivedAt: Date.now() } },
    );
    ensure(r.modifiedCount, "ARRIVAL_UNAVAILABLE");
    res.json({ ok: true });
  });
  api.get(["/admin/report", "/shops/:shopId/report"], async (req, res) => {
    const u = await current(req, cfg);
    const from =
      midnight(Date.now()) -
      (z.coerce
        .number()
        .int()
        .min(1)
        .max(31)
        .parse(req.query.days ?? 1) -
        1) *
        day;
    const shopId = req.params.shopId ? id.parse(req.params.shopId) : null;
    if (!shopId) ensure(u.role === "admin", "FORBIDDEN", 403);
    const shops = await db()
      .shops.find(shopId ? { _id: shopId } : tenantFilter(tenantOf(u)))
      .toArray();
    if (shopId) {
      ensure(shops.length, "NO_SHOP", 404);
      staff(shops[0], u, true);
    }
    const data = await Promise.all(shops.map((s) => metrics(s, from)));
    const scope = tenantFilter(tenantOf(u));
    const accountIds = await db().users.distinct("_id", scope);
    const logs = await db()
      .audit.find(
        {
          ...(shopId
            ? { shopId }
            : {
                $or: [
                  { shopId: { $in: shops.map((s) => s._id) } },
                  { shopId: "campus", actor: { $in: accountIds } },
                ],
              }),
          at: { $gte: from },
        },
        { projection: { detail: 0 } },
      )
      .sort({ at: -1 })
      .limit(150)
      .toArray();
    const users = await db()
      .users.find(
        { ...scope, _id: { $in: [...new Set(logs.map((l) => l.actor))] } },
        { projection: { email: 1 } },
      )
      .toArray();
    const auditTrail = logs.map((l) => ({
      ...l,
      actor: users.find((u) => u._id === l.actor)?.email ?? l.actor,
    }));
    if (shopId) {
      res.json({ data, auditTrail });
      return;
    }
    const ledger = await db()
      .ledger.find({ userId: { $in: accountIds }, at: { $gte: from } })
      .toArray();
    const cash = ledger.filter((l) => l.kind === "cash");
    const totals = await db()
      .users.aggregate([
        { $match: scope },
        { $group: { _id: null, sum: { $sum: "$balance" } } },
      ])
      .toArray();
    const book = await db()
      .ledger.aggregate([
        { $match: { userId: { $in: accountIds } } },
        { $group: { _id: null, sum: { $sum: "$delta" } } },
      ])
      .toArray();
    const counts = await db()
      .audit.find({
        action: "CASH_COUNT",
        actor: { $in: accountIds },
        at: { $gte: from },
      })
      .sort({ at: -1 })
      .limit(100)
      .toArray();
    const outstanding = totals[0]?.sum ?? 0;
    res.json({
      data,
      auditTrail,
      outstanding,
      counts: counts.map((c) => ({
        at: c.at,
        actor: users.find((u) => u._id === c.actor)?.email ?? c.actor,
        count: c.detail,
      })),
      variance: outstanding - (book[0]?.sum ?? 0),
      cash: cash.reduce((n, l) => n + l.delta, 0),
      online: ledger
        .filter((l) => l.kind === "online")
        .reduce((n, l) => n + l.delta, 0),
      handling: mean(
        cash.flatMap((l) => (l.handlingMs === undefined ? [] : [l.handlingMs])),
      ),
      wait: mean(
        cash.flatMap((l) => (l.waitMs === undefined ? [] : [l.waitMs])),
      ),
    });
  });
}
