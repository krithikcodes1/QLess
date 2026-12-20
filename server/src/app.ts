import { processRefund } from "./refunds.ts";
import { invite, invitations } from "./invitations.ts";
import { identity } from "./identity.ts";
import { fileURLToPath } from "node:url";
import { operations } from "./operations.ts";
import { mountReadinessRoutes } from "./readiness.ts";
import { privacyRoutes } from "./privacy.ts";
import { logEvent, recordRequestMetric } from "./infra.ts";
import { exceptions } from "./exceptions.ts";
import { paymentSignature, callback } from "./payments.ts";
import express, { type ErrorRequestHandler, type Request } from "express";
import cors from "cors";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { realtime, queueTimes } from "./live.ts";
import {
  booking,
  cart,
  checkout,
  email,
  id,
  item,
  shop,
  z,
  type Shop,
  type Order,
} from "@qless/shared";
import {
  audit,
  db,
  ensure,
  lockShop,
  Problem,
  transaction,
  type Session,
  type Intent,
} from "./db.ts";
import {
  authenticate,
  tenantOf,
  tenantFilter,
  current,
  isAllowedOrigin,
  loginUser,
  staff,
  profile,
  checkPin,
  cookie,
  sign,
  matches,
  type Config,
} from "./auth.ts";
import {
  availability,
  midnight,
  interval,
  learn,
  observe,
} from "./scheduling.ts";
import {
  serialize,
  once,
  deposit,
  quote,
  place,
  transition,
} from "./commerce.ts";

async function findShop(req: Request) {
  const found = await db().shops.findOne({ _id: id.parse(req.params.shopId) });
  ensure(found, "SHOP_NOT_FOUND", 404);
  return found;
}
function summary(s: Shop) {
  return {
    _id: s._id,
    name: s.name,
    code: s.code,
    openMinute: s.openMinute,
    closeMinute: s.closeMinute,
    paused: s.paused || s.suspended,
  };
}
const key = (req: Request) => req.get("Idempotency-Key");
export function createApp(cfg: Config) {
  const app = express(),
    server = createServer(app);
  if (cfg.secure || cfg.origin.startsWith("https://"))
    app.set("trust proxy", 1);
  const { io, notify, changed, delays } = realtime(server, cfg);
  const pickup = (o: Order) =>
    sign(
      cfg,
      "pickup:" + o._id + (o.pickupVersion ? ":" + o.pickupVersion : ""),
    );
  function receipt(o: Order) {
    const { customerId, history, ...rest } = o;
    return {
      ...rest,
      history: history.map(({ at, status, reason }) => ({
        at,
        status,
        reason,
      })),
      pickupCode: pickup(o),
    };
  }
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          "script-src": ["'self'", "'wasm-unsafe-eval'"],
          "connect-src": ["'self'", "https://fastly.jsdelivr.net"],
          "media-src": ["'self'", "data:"],
        },
      },
    }),
    cors({
      origin: (origin, cb) => cb(null, isAllowedOrigin(origin, cfg)),
      credentials: true,
    }),
    express.json({ limit: "150kb" }),
  );
  app.use((req, res, next) => {
    const startMs = Date.now();
    res.on("finish", () =>
      recordRequestMetric(Date.now() - startMs, res.statusCode),
    );
    res.setHeader("Cache-Control", "no-store");
    if (req.method !== "GET") {
      ensure(isAllowedOrigin(req.headers.origin, cfg), "ORIGIN_DENIED", 403);
      ensure(req.is("application/json"), "JSON_REQUIRED", 415);
    }
    next();
  });
  const api = express.Router();
  app.use("/api", api);
  operations(api, cfg, io);
  invitations(api, cfg, io);
  mountReadinessRoutes(api, cfg, io);
  privacyRoutes(api, cfg);
  const sensitive = rateLimit({ windowMs: 60000, limit: 30 });
  api.get("/health", (_req, res) =>
    res.json({
      status: "ok",
      demo: !!cfg.demo,
      localEmail: !!cfg.localEmail,
      staging: !!cfg.staging,
      domain: cfg.domain,
      gateway: cfg.simulator ? "simulator" : "disabled",
    }),
  );
  if (cfg.demo && cfg.simulator) {
    api.post("/auth/demo", sensitive, async (req, res) => {
      const account = z
        .enum(["student", "kitchen", "owner", "counter", "admin"])
        .parse(req.body.account);
      const user = await db().users.findOne({
        email: account + "@" + cfg.domain,
      });
      ensure(user, "UNKNOWN_ACCOUNT", 404);
      res.setHeader("Set-Cookie", cookie(cfg, user)).json(profile(user));
    });
  }
  identity(api, cfg, rateLimit({ windowMs: 60000, limit: 30 }), io);
  api.post("/auth/login", sensitive, (req, res) => loginUser(req, res, cfg));
  api.post("/auth/logout", async (req, res) => {
    const u = await current(req, cfg);
    await transaction(async (session) => {
      await db().users.updateOne(
        { _id: u._id }, { $inc: { version: 1 } }, { session },
      );
      await db().sessions.updateMany(
        { userId: u._id }, { $set: { revoked: true } }, { session },
      );
    });
    io.in("user:" + u._id).disconnectSockets();
    res.setHeader("Set-Cookie", cookie(cfg)).sendStatus(204);
  });
  api.get(["/me", "/session"], async (req, res) => {
    const u =
      req.path === "/session"
        ? await authenticate(req.headers.cookie, cfg)
        : await current(req, cfg);
    if (!u) {
      res.json(null);
      return;
    }
    const shops = await db()
      .shops.find({
        $and: [
          tenantFilter(tenantOf(u)),
          { $or: [{ ownerId: u._id }, { kitchen: u._id }] },
        ],
      })
      .toArray();
    res.json({
      ...profile(u),
      shops: shops.map((s) => ({
        ...summary(s),
        role: s.ownerId === u._id ? "owner" : "kitchen",
      })),
    });
  });
  api.post("/shops", async (req, res) => {
    const admin = await current(req, cfg, "admin");
    const { ownerEmail, ...input } = shop.parse(req.body);
    const throughput = input.ordersPerSlot * input.averageBasketWeight;
    ensure(
      input.closeMinute > input.openMinute &&
        (input.closeMinute - input.openMinute) % 10 === 0 &&
        throughput >= input.minThroughput &&
        throughput <= input.maxThroughput,
      "INVALID_SETTINGS",
      400,
    );
    const owner = await db().users.findOne({
      email: ownerEmail,
      ...tenantFilter(tenantOf(admin)),
    });
    ensure(owner, "OWNER_ACCOUNT_REQUIRED", 404);
    const s: Shop = {
      ...input,
      _id: randomUUID(),
      tenantId: tenantOf(admin),
      ownerId: owner._id,
      kitchen: [],
      throughput,
      paused: false,
      boosts: {},
      reductions: {},
      revision: 0,
      learningSince: Date.now(),
    };
    const invitation = await transaction(async (session) => {
      ensure(
        !(await db().shops.findOne({ code: s.code }, { session })),
        "DUPLICATE",
      );
      return invite(
        admin,
        owner,
        { role: "owner", draft: s, shopName: s.name },
        session,
      );
    });
    res.status(201).json(invitation);
  });
  api.get("/shops", async (_req, res) =>
    res.json((await db().shops.find().toArray()).map(summary)),
  );
  const base = "/shops/:shopId";
  async function edit(
    req: Request,
    ownerOnly: boolean,
    action: string,
    fn: (s: Shop, session: Session) => Promise<unknown>,
  ) {
    const u = await current(req, cfg),
      shopId = id.parse(req.params.shopId);
    const result = await transaction(async (session) => {
      const s = await lockShop(shopId, session);
      staff(s, u, ownerOnly);
      const result = await fn(s, session);
      await audit(shopId, u._id, action, result, session);
      return result;
    });
    changed(shopId);
    return result;
  }
  api.patch(base + "/settings", async (req, res) => {
    const patch = shop
      .omit({
        ownerEmail: true,
        code: true,
      })
      .partial()
      .parse(req.body);
    ensure(Object.keys(patch).length, "EMPTY_PATCH", 400);
    res.json(
      await edit(req, true, "SETTINGS", async (s, session) => {
        const revised = { ...s, ...patch };
        ensure(
          revised.closeMinute > revised.openMinute &&
            (revised.closeMinute - revised.openMinute) % 10 === 0,
          "INVALID_HOURS",
          400,
        );
        if (
          revised.openMinute !== s.openMinute ||
          revised.closeMinute !== s.closeMinute
        ) {
          const now = Date.now();
          ensure(
            !(await db().orders.findOne(
              {
                shopId: s._id,
                status: { $in: ["ACCEPTED", "PREPARING", "READY"] },
              },
              { session },
            )) &&
              !(await db().intents.findOne(
                { shopId: s._id, state: "PENDING", expiresAt: { $gt: now } },
                { session },
              )),
            "FINISH_ACTIVE_ORDERS_FIRST",
          );
        }
        if (
          revised.ordersPerSlot !== s.ordersPerSlot ||
          revised.averageBasketWeight !== s.averageBasketWeight
        ) {
          revised.throughput =
            revised.ordersPerSlot * revised.averageBasketWeight;
        }
        ensure(
          revised.minThroughput <= revised.throughput &&
            revised.throughput <= revised.maxThroughput,
          "INVALID_SETTINGS",
          400,
        );
        revised.learningSince = Date.now();
        await db().shops.replaceOne({ _id: s._id }, revised, { session });
        return { ...patch, throughput: revised.throughput };
      }),
    );
  });
  api.post(base + "/staff", async (req, res) => {
    const memberEmail = email.parse(req.body?.email);
    const actor = await current(req, cfg);
    const invitation = await transaction(async (session) => {
      const s = await lockShop(id.parse(req.params.shopId), session);
      staff(s, actor, true);
      const target = await db().users.findOne(
        { email: memberEmail, ...tenantFilter(tenantOf(actor)) },
        { session },
      );
      ensure(target, "USER_NOT_FOUND", 404);
      ensure(
        s.ownerId !== target._id && !s.kitchen.includes(target._id),
        "ALREADY_STAFF",
      );
      return invite(
        actor,
        target,
        { role: "kitchen", shopId: s._id, shopName: s.name },
        session,
      );
    });
    res.status(201).json(invitation);
  });
  api.get(base + "/menu", async (req, res) => {
    const s = await findShop(req);
    res.json(
      await db()
        .menu.find({
          shopId: s._id,
          archived: { $ne: true },
          ...(req.query.all === "true" ? {} : { available: true }),
        })
        .toArray(),
    );
  });
  api.post(base + "/menu", async (req, res) => {
    const data = item.parse(req.body);
    res.status(201).json(
      await edit(req, true, "MENU_ADD", async (s, session) => {
        const row = { ...data, _id: randomUUID(), shopId: s._id };
        await db().menu.insertOne(row, { session });
        return row;
      }),
    );
    io.emit("menu:update", { shopId: req.params.shopId });
  });
  api.patch(base + "/menu/:itemId", async (req, res) => {
    const patch = item.partial().parse(req.body);
    if (patch.archived) patch.available = false;
    ensure(Object.keys(patch).length, "EMPTY_PATCH", 400);
    res.json(
      await edit(
        req,
        Object.keys(patch).some((k) => k !== "available"),
        "MENU_EDIT",
        async (s, session) => {
          const row = await db().menu.findOneAndUpdate(
            { _id: id.parse(req.params.itemId), shopId: s._id },
            { $set: patch },
            { session, returnDocument: "after" },
          );
          ensure(row, "ITEM_NOT_FOUND", 404);
          return row;
        },
      ),
    );
    io.emit("menu:update", { shopId: req.params.shopId });
  });
  api.get(base + "/slots", async (req, res) =>
    res.json(await availability(await findShop(req), Date.now())),
  );
  api.post(base + "/quote", async (req, res) => {
    const s = await findShop(req),
      { items } = cart.parse(req.body);
    const result = await quote(s._id, items);
    const available = (await availability(s, Date.now())).filter(
      (slot) => slot.remaining >= result.weight,
    );
    const alternatives = [];
    // Match every line and quantity so the suggested time covers the entire basket.
    const names = result.lines.map((l) => l.name);
    const candidates = await db()
      .menu.find({
        available: true,
        shopId: { $ne: s._id },
        name: { $in: names },
      })
      .toArray();
    for (const shopId of new Set(candidates.map((i) => i.shopId))) {
      const matched = result.lines.flatMap((l) => {
        const m = candidates.find(
          (c) => c.shopId === shopId && c.name === l.name,
        );
        return m ? [{ ...m, quantity: l.quantity }] : [];
      });
      if (
        matched.length !== names.length ||
        new Set(matched.map((m) => m._id)).size !== names.length
      )
        continue;
      const other = await db().shops.findOne({ _id: shopId });
      if (!other || other.paused) continue;
      const weight = matched.reduce(
        (sum, m) => sum + m.quantity * m.prepWeight,
        0,
      );
      const slot = (await availability(other, Date.now())).find(
        (t) => t.remaining >= weight,
      );
      if (slot)
        alternatives.push({
          shop: other.name,
          items: matched,
          deadline: slot.deadline,
          total: matched.reduce((sum, m) => sum + m.quantity * m.pricePaise, 0),
        });
    }
    res.json({
      ...result,
      available,
      alternatives: alternatives.sort(
        (a, b) => a.deadline - b.deadline || a.total - b.total,
      ),
    });
  });
  api.patch(base + "/capacity", async (req, res) => {
    const input = z
      .discriminatedUnion("action", [
        z.strictObject({ action: z.literal("pause"), paused: z.boolean() }),
        z.strictObject({
          action: z.literal("behind"),
          percent: z.int().min(0).max(100).default(40),
          slots: z.int().min(2).max(3).default(2),
        }),
        z.strictObject({
          action: z.literal("boost"),
          deadline: z.int(),
          points: z.int().min(0).max(500),
        }),
      ])
      .parse(req.body);
    res.json(
      await edit(req, false, "CAPACITY", async (s, session) => {
        const slots = await availability(s, Date.now(), session);
        if (input.action === "pause") {
          ensure(!s.suspended, "SHOP_SUSPENDED");
          s.paused = input.paused;
          s.learningSince = Date.now();
        } else if (input.action === "behind") {
          s.reductions = Object.fromEntries(
            slots.slice(0, input.slots).map((t) => [t.deadline, input.percent]),
          );
        } else {
          ensure(
            slots.some((t) => t.deadline === input.deadline),
            "INVALID_SLOT",
            400,
          );
          s.boosts[input.deadline] = input.points;
        }
        await db().shops.replaceOne({ _id: s._id }, s, { session });
        return input;
      }),
    );
  });
  api.get("/wallet", async (req, res) => {
    const u = await current(req, cfg, "student");
    res.json({
      pending: await db()
        .intents.find({
          customerId: u._id,
          state: "PENDING",
          expiresAt: { $gt: Date.now() },
        })
        .toArray(),
      balancePaise: u.balance,
      studentQr: u.qr,
      ledger: await db()
        .ledger.find({ userId: u._id })
        .sort({ at: -1 })
        .limit(100)
        .toArray(),
    });
  });
  const amount = z.int().positive().max(100000);
  api.get("/counter/today", async (req, res) => {
    const u = await current(req, cfg, "counter");
    const entries = await db()
      .ledger.find({
        actor: u._id,
        kind: "cash",
        at: { $gte: midnight(Date.now()) },
      })
      .sort({ at: -1 })
      .toArray();
    const last = await db().audit.findOne(
      {
        action: "CASH_COUNT",
        actor: u._id,
        at: { $gte: midnight(Date.now()) },
      },
      { sort: { at: -1 } },
    );
    res.json({
      last: last?.detail,
      entries,
      total: entries.reduce((sum, e) => sum + e.delta, 0),
    });
  });
  api.post("/counter/count", async (req, res) => {
    const u = await current(req, cfg, "counter");
    const counted = z.int().min(0).max(100000000).parse(req.body.counted);
    const result = await once(
      "count:" + u._id,
      key(req),
      { counted },
      async (session) => {
        const entries = await db()
          .ledger.find(
            { actor: u._id, kind: "cash", at: { $gte: midnight(Date.now()) } },
            { session },
          )
          .toArray();
        const expected = entries.reduce((sum, e) => sum + e.delta, 0);
        const detail = { counted, expected, difference: counted - expected };
        await audit("campus", u._id, "CASH_COUNT", detail, session);
        return detail;
      },
    );
    res.json(result.value);
  });
  api.post("/counter/topup", sensitive, async (req, res) => {
    const u = await current(req, cfg, "counter");
    const input = z
      .strictObject({
        studentQr: id,
        amountPaise: amount,
        handlingMs: z.int().nonnegative().max(86400000).optional(),
        waitMs: z.int().nonnegative().max(86400000).optional(),
      })
      .parse(req.body);
    const student = await db().users.findOne({
      qr: input.studentQr,
      ...tenantFilter(tenantOf(u)),
      active: { $ne: false },
      role: "student",
    });
    ensure(student, "UNKNOWN_STUDENT", 404);
    const { value: result } = await once(
      "cash:" + u._id,
      key(req),
      input,
      (s) =>
        deposit(
          student._id,
          input.amountPaise,
          "cash",
          u._id,
          randomUUID(),
          s,
          { handlingMs: input.handlingMs, waitMs: input.waitMs },
        ),
    );
    io.to("user:" + student._id).emit("wallet:update");
    res.json(result);
  });
  api.post(
    base + "/orders",
    rateLimit({ windowMs: 60000, limit: 600 }),
    async (req, res) => {
      const u = await current(req, cfg, "student"),
        shopId = id.parse(req.params.shopId);
      const { pin, ...input } = checkout.parse(req.body);
      await checkPin(u, pin);
      const { value, replay } = await serialize(shopId, () =>
        once("order:" + u._id, key(req), { shopId, ...input }, (s) =>
          place(shopId, u._id, input, false, s),
        ),
      );
      const o = value as Order;
      if (!replay) notify(o);
      io.to("user:" + u._id).emit("wallet:update");
      res.status(201).json(receipt(o));
    },
  );
  api.post(base + "/walkin", sensitive, async (req, res) => {
    const operator = await current(req, cfg),
      shop = await findShop(req);
    staff(shop, operator);
    const {
      email: address,
      pin,
      ...input
    } = checkout
      .extend({ email: z.string().trim().min(1).max(120) })
      .parse(req.body);
    const u = await db().users.findOne({
      role: "student",
      ...(address.includes("@")
        ? { email: address.toLowerCase() }
        : {
            $or: [
              { registerNo: address.toUpperCase() },
              { email: (address + "@" + cfg.domain).toLowerCase() },
            ],
          }),
    });
    ensure(
      u && u.active !== false && tenantOf(u) === tenantOf(operator),
      "UNKNOWN_STUDENT",
      404,
    );
    await checkPin(u, pin);
    const { value, replay } = await serialize(shop._id, () =>
      once(
        "walkin:" + operator._id,
        key(req),
        { address, shopId: shop._id, ...input },
        async (session) => {
          const order = await place(shop._id, u._id, input, false, session);
          await audit(
            shop._id,
            operator._id,
            "WALK_IN",
            { orderId: order._id },
            session,
          );
          return order as Order;
        },
      ),
    );
    if (!replay) notify(value);
    io.to("user:" + u._id).emit("wallet:update");
    res.status(201).json(receipt(value));
  });
  api.get("/orders", async (req, res) => {
    const u = await current(req, cfg);
    res.json(
      (
        await db()
          .orders.find({ customerId: u._id })
          .sort({ createdAt: -1 })
          .limit(100)
          .toArray()
      ).map(receipt),
    );
  });
  api.get("/orders/:orderId", async (req, res) => {
    const u = await current(req, cfg);
    const o = await db().orders.findOne({
      _id: id.parse(req.params.orderId),
      customerId: u._id,
    });
    ensure(o, "ORDER_NOT_FOUND", 404);
    const eta = (await queueTimes(o.shopId)).get(o._id);
    res.json({ ...receipt(o), estimatedReadyAt: o.readyAt ?? eta });
  });
  api.get(base + "/queue", async (req, res) => {
    const s = await findShop(req);
    staff(s, await current(req, cfg));
    const orders = await db()
      .orders.find({
        shopId: s._id,
        status: { $in: ["ACCEPTED", "PREPARING", "READY"] },
      })
      .sort({ deadline: 1, createdAt: 1 })
      .toArray();
    res.json({
      orders,
      menu: await db().menu.find({ shopId: s._id }).toArray(),
    });
  });
  exceptions(
    api,
    cfg,
    (o) => {
      notify(o);
      io.emit("board:ready", { shopId: o.shopId });
      io.to("user:" + o.customerId).emit("wallet:update");
    },
    changed,
  );
  api.get(base + "/board", async (req, res) => {
    const s = await findShop(req);
    const ready = await db()
      .orders.find({
        shopId: s._id,
        status: "READY",
        expiresAt: { $gt: Date.now() },
      }, { projection: { token: 1, _id: 0 } })
      .toArray();
    res.json({ name: s.name, tokens: ready.map((o) => o.token) });
  });
  api.post(base + "/orders/:orderId/reissue", sensitive, async (req, res) => {
    const u = await current(req, cfg),
      shopId = id.parse(req.params.shopId),
      orderId = id.parse(req.params.orderId);
    const input = z
      .strictObject({
        email: z.string().trim().min(1).max(120),
        checked: z.literal(true),
        reason: z.string().trim().min(3).max(120),
      })
      .parse(req.body);
    const updated = await transaction(async (session) => {
      staff(await lockShop(shopId, session), u);
      const account = await db().users.findOne(
        {
          $or: [
            { email: input.email.toLowerCase() },
            { registerNo: input.email.toUpperCase() },
          ],
        },
        { session },
      );
      ensure(
        account && tenantOf(account) === tenantOf(u),
        "CHECK_STUDENT_ID",
        403,
      );
      const order = await db().orders.findOneAndUpdate(
        {
          _id: orderId,
          shopId,
          customerId: account._id,
          status: { $in: ["ACCEPTED", "PREPARING", "READY"] },
          $or: [
            { expiresAt: { $exists: false } },
            { expiresAt: { $gt: Date.now() } },
          ],
        },
        { $inc: { pickupVersion: 1 } },
        { session, returnDocument: "after" },
      );
      ensure(order, "CHECK_STUDENT_ID_OR_ORDER", 403);
      await audit(
        shopId,
        u._id,
        "REPLACE_QR",
        { orderId, reason: input.reason, version: order.pickupVersion },
        session,
      );
      return order;
    });
    notify(updated);
    res.json(receipt(updated));
  });
  api.patch(base + "/orders/:orderId", async (req, res) => {
    const u = await current(req, cfg),
      shopId = id.parse(req.params.shopId),
      orderId = id.parse(req.params.orderId);
    const input = z
      .strictObject({
        status: z.enum([
          "PREPARING",
          "READY",
          "COLLECTED",
          "CANCELLED_BY_STAFF",
        ]),
        pickupCode: z.string().optional(),
        reason: z.string().trim().min(1).max(200).optional(),
      })
      .parse(req.body);
    const o = await transaction(async (session) => {
      const s = await lockShop(shopId, session);
      staff(s, u);
      if (input.status === "COLLECTED") {
        const saved = await db().orders.findOne(
          { _id: orderId, shopId },
          { session },
        );
        ensure(saved, "ORDER_NOT_FOUND", 404);
        ensure(
          matches(input.pickupCode ?? "", pickup(saved)),
          "INVALID_PICKUP",
          403,
        );
      }
      return transition(
        shopId,
        orderId,
        u._id,
        input.status,
        session,
        input.reason,
      );
    });
    notify(o);
    if (input.status === "CANCELLED_BY_STAFF")
      io.to("user:" + o.customerId).emit("wallet:update");
    res.json(o);
  });
  if (cfg.simulator) {
    api.post("/simulator/refund/:orderId/:refundId", async (req, res) => {
      const u = await current(req, cfg);
      const state = await processRefund(
        id.parse(req.params.orderId),
        id.parse(req.params.refundId),
        z.enum(["fail", "retry"]).parse(req.body.action),
        u,
      );
      res.json({ state });
    });
    api.post("/wallet/intents", sensitive, async (req, res) => {
      const u = await current(req, cfg, "student");
      const data = z.strictObject({ amountPaise: amount }).parse(req.body);
      const { value: intent } = await once(
        "topup:" + u._id,
        key(req),
        data,
        async (session) => {
          const i: Intent = {
            _id: randomUUID(),
            customerId: u._id,
            amount: data.amountPaise,
            expiresAt: Date.now() + interval,
            state: "PENDING",
          };
          await db().intents.insertOne(i, { session });
          return i;
        },
      );
      res.status(201).json(intent);
    });
    api.post(base + "/guest", sensitive, async (req, res) => {
      const shopId = id.parse(req.params.shopId),
        input = booking.parse(req.body);
      const nonce = z.uuidv4().parse(key(req));
      const { value } = await serialize(shopId, () =>
        once("guest", nonce, { shopId, ...input }, (s) =>
          place(shopId, "guest:" + randomUUID(), input, true, s),
        ),
      );
      const i = value as Intent;
      changed(shopId);
      res.status(201).json({
        intentId: i._id,
        amountPaise: i.amount,
        expiresAt: i.expiresAt,
        trackingKey: sign(cfg, "track:" + i._id),
      });
    });
    api.post(
      [
        "/simulator/:intentId/pay",
        "/simulator/:intentId/fail",
        "/simulator/:intentId/delay",
        "/simulator/webhook",
      ],
      sensitive,
      async (req, res) => {
        let body = req.body,
          signature = req.get("X-Payment-Signature") ?? "";
        if (req.params.intentId) {
          const intent = await db().intents.findOne({
            _id: id.parse(req.params.intentId),
          });
          ensure(intent, "INTENT_NOT_FOUND", 404);
          if (req.path.endsWith("/delay")) {
            await db().intents.updateOne(
              { _id: intent._id, state: "PENDING" },
              { $set: { callbackDue: true } },
            );
            res.json({ state: "PENDING" });
            return;
          }
          body = {
            intentId: intent._id,
            amount: intent.amount,
            status: req.path.endsWith("/fail") ? "failed" : "paid",
          };
          signature = paymentSignature(cfg, body);
        }
        const { value: result, replay } = await callback(cfg, body, signature);
        if (result.shopId) {
          const order = result.orderId
            ? await db().orders.findOne({ _id: result.orderId })
            : null;
          if (order && !replay) notify(order);
          else changed(result.shopId);
        } else io.to("user:" + result.customerId).emit("wallet:update");
        res.json({ state: result.state });
      },
    );
    api.get("/guest/:intentId", async (req, res) => {
      const intentId = id.parse(req.params.intentId);
      ensure(
        matches(
          req.get("X-Tracking-Key") ?? "",
          sign(cfg, "track:" + intentId),
        ),
        "INVALID_LINK",
        403,
      );
      const i = await db().intents.findOne({ _id: intentId });
      ensure(
        i?.shopId && Date.now() < i.expiresAt + 86400000,
        "LINK_EXPIRED",
        410,
      );
      const o = i.orderId
        ? await db().orders.findOne({ _id: i.orderId })
        : null;
      const eta = o ? (await queueTimes(o.shopId)).get(o._id) : undefined;
      res.json({
        state: i.state,
        amountPaise: i.amount,
        expiresAt: i.expiresAt,
        order: o ? { ...receipt(o), estimatedReadyAt: o.readyAt ?? eta } : null,
      });
    });
  }
  api.get(base + "/dashboard", async (req, res) => {
    const s = await findShop(req);
    staff(s, await current(req, cfg), true);
    const orders = await db()
      .orders.find({
        shopId: s._id,
        createdAt: { $gte: midnight(Date.now()) },
        status: { $ne: "CANCELLED_BY_STAFF" },
      })
      .toArray();
    const prepped = orders.filter((o) => o.readyAt);
    res.json({
      shop: s,
      learning: await db()
        .audit.find({ shopId: s._id, action: "LEARN" })
        .sort({ at: -1 })
        .limit(24)
        .toArray(),
      slots: await availability(s, Date.now()),
      orders: orders.length,
      salesPaise: orders.reduce((n, o) => n + o.totalPaise, 0),
      meanReadyMs: prepped.length
        ? prepped.reduce((n, o) => n + o.readyAt! - o.createdAt, 0) /
          prepped.length
        : null,
      audit: await db()
        .audit.find({ shopId: s._id })
        .sort({ at: -1 })
        .limit(50)
        .toArray(),
    });
  });
  api.get("/admin/dashboard", async (req, res) => {
    const admin = await current(req, cfg, "admin");
    const scope = tenantFilter(tenantOf(admin));
    const shopIds = await db().shops.distinct("_id", scope);
    const userIds = await db().users.distinct("_id", scope);
    const from = midnight(Date.now());
    const sales = await db()
      .orders.aggregate([
        {
          $match: {
            shopId: { $in: shopIds },
            createdAt: { $gte: from },
            status: { $ne: "CANCELLED_BY_STAFF" },
          },
        },
        {
          $group: {
            _id: "$shopId",
            orders: { $sum: 1 },
            salesPaise: { $sum: "$totalPaise" },
          },
        },
      ])
      .toArray();
    const funds = await db()
      .ledger.aggregate([
        { $match: { userId: { $in: userIds }, at: { $gte: from } } },
        { $group: { _id: "$kind", paise: { $sum: "$delta" } } },
      ])
      .toArray();
    res.json({ sales, funds });
  });
  if (cfg.secure || cfg.demo || process.env.SERVE_WEB === "true") {
    const root = fileURLToPath(new URL("../../client/dist/", import.meta.url));
    app.use(express.static(root));
    app.get(/^\/(?!api(?:\/|$)|socket\.io(?:\/|$)).*/, (_req, res) =>
      res.sendFile("index.html", { root }),
    );
  }
  app.use((_req, res) => {
    res.status(404).json({ code: "NOT_FOUND" });
  });
  const errors: ErrorRequestHandler = (e, _req, res, _next) => {
    if (e instanceof Problem && e.code === "SLOT_UNAVAILABLE") {
      const shopId = _req.path.match(/shops\/([a-f0-9-]+)/)?.[1];
      if (shopId)
        void db()
          .audit.insertOne({
            _id: randomUUID(),
            actor: "system",
            shopId,
            action: "REFUSED",
            detail: {},
            at: Date.now(),
          })
          .catch(() => console.error("Refusal log unavailable"));
    }
    if (e instanceof Problem)
      res.status(e.status).json({ code: e.code, details: e.details });
    else if (e instanceof z.ZodError)
      res.status(400).json({ code: "INVALID_INPUT", issues: e.issues });
    else if (e?.code === 11000) res.status(409).json({ code: "DUPLICATE" });
    else if (e.status === 400 || e.status === 413)
      res.status(e.status).json({ code: "INVALID_BODY" });
    else {
      logEvent("error", "api_failure", { errno: Number.isInteger(e?.code) ? e.code : undefined });
      res.status(500).json({ code: "INTERNAL_ERROR" });
    }
  };
  app.use(errors);

  async function tick() {
    const now = Date.now();
    const d = db();
    if (cfg.simulator) {
      for (const order of await d.orders
        .find({ "refunds.state": "PENDING" })
        .limit(100)
        .toArray()) {
        for (const r of order.refunds ?? [])
          if (r.state === "PENDING")
            await processRefund(order._id, r.id, "complete");
      }
      for (const intent of await d.intents
        .find({ callbackDue: true })
        .toArray()) {
        const event = {
          intentId: intent._id,
          amount: intent.amount,
          status: "paid",
        };
        const { value } = await callback(
          cfg,
          event,
          paymentSignature(cfg, event),
        );
        await d.intents.updateOne(
          { _id: intent._id },
          { $unset: { callbackDue: "" } },
        );
        if (value.orderId) {
          const order = await d.orders.findOne({ _id: value.orderId });
          if (order) notify(order);
        } else io.to("user:" + intent.customerId).emit("wallet:update");
      }
    }
    await delays();
    for (const o of await d.orders
      .find({ status: "READY", expiresAt: { $lte: now } })
      .toArray()) {
      const updated = await transaction(async (session) => {
        await lockShop(o.shopId, session);
        if (
          !(await d.orders.findOne(
            { _id: o._id, status: "READY" },
            { session },
          ))
        )
          return;
        return transition(o.shopId, o._id, "system", "EXPIRED", session);
      });
      if (updated) notify(updated);
    }
    const expired = await d.intents.distinct("shopId", {
      state: "PENDING",
      expiresAt: { $lte: now },
    });
    await d.intents.updateMany(
      { state: "PENDING", expiresAt: { $lte: now } },
      { $set: { state: "EXPIRED" } },
    );
    for (const shopId of expired) if (shopId) changed(shopId);
    for (const shop of await d.shops
      .find({ paused: false, learningSince: { $lte: now - 3 * interval } })
      .toArray()) {
      await transaction(async (session) => {
        const s = await lockShop(shop._id, session);
        if (s.paused || s.learningSince > now - 3 * interval) return;
        const start = now - 3 * interval;
        const work = await d.orders
          .find(
            {
              shopId: s._id,
              $or: [
                { readyAt: { $gte: start } },
                { status: { $in: ["ACCEPTED", "PREPARING"] } },
                { status: "CANCELLED_BY_STAFF", "history.at": { $gte: start } },
              ],
            },
            { session },
          )
          .toArray();
        const samples = observe(work, start),
          throughput = learn(s, samples);
        await d.shops.updateOne(
          { _id: s._id },
          {
            $set: {
              throughput,
              learningSince: samples.length ? now : start + interval,
              boosts: Object.fromEntries(
                Object.entries(s.boosts).filter(
                  ([deadline]) => Number(deadline) > now,
                ),
              ),
            },
          },
          { session },
        );
        if (samples.length)
          await audit(
            s._id,
            "system",
            "LEARN",
            { samples, previous: s.throughput, throughput },
            session,
          );
      });
      changed(shop._id);
    }
  }
  return { app, server, io, tick };
}
