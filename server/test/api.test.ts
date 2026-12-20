import { beforeAll, afterAll, test, expect } from "vitest";
import { testReplica } from "./replica.ts";
import type { MongoMemoryReplSet } from "mongodb-memory-server-core";
import mongoose from "mongoose";
import supertest from "supertest";
import { io as client } from "socket.io-client";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/app.ts";
import { createUser, cookie } from "../src/auth.ts";
import { connect, db, type User } from "../src/db.ts";
import { midnight, interval, day, minute } from "../src/scheduling.ts";
import type { Shop } from "@qless/shared";
const config = {
  secret: randomUUID(),
  origin: "http://localhost:5173",
  domain: "campus.test",
  simulator: true,
  demo: true,
  secure: false,
};
const { server, io, tick } = createApp(config);
const api = supertest(server);
let rs: MongoMemoryReplSet,
  admin: User,
  owner: User,
  counter: User,
  student: User,
  shop: Shop,
  base: string;
const credentials = { password: "examplepassword", pin: "1234" };
const auth = (u: User) => ({ Cookie: cookie(config, u).split(";")[0] });
let cart: {
  deadline: number;
  items: { itemId: string; pricePaise: number; quantity: number }[];
};
const originalNow = Date.now;
let now: number;
const book = (u: User, key: string = randomUUID(), input = cart) =>
  api
    .post(base + "/orders")
    .set(auth(u))
    .set("Idempotency-Key", key)
    .send({ ...input, pin: credentials.pin });
beforeAll(async () => {
  rs = await testReplica();
  await connect(rs.getUri("test"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  // Keep business time away from closing, regardless of when CI runs.
  now = midnight(Date.now()) + day / 2;
  const real = Date.now.bind(Date),
    offset = now - real();
  Date.now = () => real() + offset;
  admin = await createUser(
    { ...credentials, email: "admin@campus.test" },
    "admin",
  );
  owner = await createUser({ ...credentials, email: "owner@campus.test" });
  counter = await createUser(
    { ...credentials, email: "cash@campus.test" },
    "counter",
  );
  student = await createUser({ ...credentials, email: "student@campus.test" });
  const firstInvite = (
    await api
      .post("/api/shops")
      .set(auth(admin))
      .send({
        ownerEmail: owner.email,
        name: "Campus",
        code: "CB",
        openMinute: 0,
        closeMinute: 1440,
        staffCount: 4,
        ordersPerSlot: 5,
        averageBasketWeight: 4,
        minThroughput: 2,
        maxThroughput: 60,
      })
      .expect(201)
  ).body;
  await api
    .post("/api/invitations/" + firstInvite.invitationId)
    .set(auth(owner))
    .send({ action: "accept" })
    .expect(200);
  shop = (await db().shops.findOne({ code: "CB" }))!;
  base = "/api/shops/" + shop._id;
  const m = await api
    .post(base + "/menu")
    .set(auth(owner))
    .send({
      name: "Dosa",
      category: "Breakfast",
      pricePaise: 1000,
      prepWeight: 4,
      available: true,
    })
    .expect(201);
  cart = {
    deadline: now + 3 * interval,
    items: [{ itemId: m.body._id, pricePaise: 1000, quantity: 1 }],
  };
}, 180000);
afterAll(async () => {
  Date.now = originalNow;
  await io.close();
  await mongoose.disconnect();
  await rs?.stop();
});
test("demo email sign-up with unique registerNo, login, protected queue and PIN cooldown", async () => {
  const data = {
    email: "new@example.test",
    registerNo: "TEST2026001",
    ...credentials,
  };
  await api
    .post("/api/auth/register")
    .send({ ...data, role: "admin" })
    .expect(400);
  await api.post("/api/auth/register").send(data).expect(400);
  const code = (
    await api
      .post("/api/auth/challenge")
      .send({ email: data.email, purpose: "register" })
      .expect(200)
  ).body.previewCode;
  await api
    .post("/api/auth/register")
    .send({ ...data, registerNo: undefined, code })
    .expect(400);
  const reg = await api
    .post("/api/auth/register")
    .send({ ...data, code })
    .expect(201);
  expect(reg.body.registerNo).toBe("TEST2026001");
  await api
    .post("/api/auth/register")
    .send({ ...data, code })
    .expect(403);
  const dupCode = (
    await api
      .post("/api/auth/challenge")
      .send({ email: "other@example.test", purpose: "register" })
      .expect(200)
  ).body.previewCode;
  await api
    .post("/api/auth/register")
    .send({
      email: "other@example.test",
      registerNo: "TEST2026001",
      ...credentials,
      code: dupCode,
    })
    .expect(409);
  const agent = supertest.agent(server);
  await agent
    .post("/api/auth/login")
    .send({ email: data.email, password: data.password })
    .expect(200);
  await agent.get(base + "/queue").expect(403);
  for (const expected of [403, 403, 403, 429])
    await agent
      .post(base + "/orders")
      .send({ ...cart, pin: "0000" })
      .expect(expected);
});
test("duplicate deposit and checkout, live status, pickup once and board privacy", async () => {
  const ref = randomUUID();
  for (let n = 0; n < 2; n++)
    await api
      .post("/api/counter/topup")
      .set(auth(counter))
      .set("Idempotency-Key", ref)
      .send({ studentQr: student.qr, amountPaise: 3000 })
      .expect(200);
  const socket = client(
    "http://127.0.0.1:" + (server.address() as AddressInfo).port,
    { extraHeaders: auth(student), transports: ["websocket"] },
  );
  try {
    await new Promise<void>((resolve) => socket.once("subscribed", resolve));
    const key = randomUUID();
    const [a, b] = await Promise.all([book(student, key), book(student, key)]);
    expect(a.status).toBe(201);
    expect(a.body._id).toBe(b.body._id);
    expect(
      (await api.get("/api/wallet").set(auth(student))).body.balancePaise,
    ).toBe(2000);
    const path = base + "/orders/" + a.body._id;
    await api
      .patch(path)
      .set(auth(owner))
      .send({ status: "READY" })
      .expect(409);
    await api
      .patch(path)
      .set(auth(owner))
      .send({ status: "PREPARING" })
      .expect(200);
    const start = performance.now();
    const event = new Promise<number>((resolve) =>
      socket.on("order:status", (o) => {
        if (o.status === "READY") resolve(performance.now() - start);
      }),
    );
    await api
      .patch(path)
      .set(auth(owner))
      .send({ status: "READY" })
      .expect(200);
    const elapsed = await event;
    console.log(
      "Local READY request to Socket.IO event (ms)",
      elapsed.toFixed(1),
    );
    expect(elapsed).toBeLessThan(2000);
    expect((await api.get(base + "/board")).body).toEqual({
      name: "Campus",
      tokens: ["CB-001"],
    });
    await api
      .patch(path)
      .set(auth(owner))
      .send({ status: "COLLECTED", pickupCode: "bad" })
      .expect(403);
    const proof = {
      checked: true,
      email: student.email,
      reason: "Missing paper slip",
    };
    await api
      .post(path + "/reissue")
      .set(auth(owner))
      .send({ ...proof, email: counter.email })
      .expect(403);
    const fresh = (
      await api
        .post(path + "/reissue")
        .set(auth(owner))
        .send(proof)
        .expect(200)
    ).body;
    expect(fresh.pickupCode).not.toEqual(a.body.pickupCode);
    await api
      .patch(path)
      .set(auth(owner))
      .send({ status: "COLLECTED", pickupCode: a.body.pickupCode })
      .expect(403);
    expect(
      await db().audit.countDocuments({
        action: "REPLACE_QR",
        "detail.orderId": a.body._id,
      }),
    ).toBe(1);
    for (const expected of [200, 409])
      await api
        .patch(path)
        .set(auth(owner))
        .send({ status: "COLLECTED", pickupCode: fresh.pickupCode })
        .expect(expected);
    expect((await api.get(base + "/board")).body.tokens).toEqual([]);
  } finally {
    socket.close();
  }
}, 15000);
test("two simultaneous checkouts cannot overspend, cancellation reverses once", async () => {
  const purchase = {
    ...cart,
    deadline: now + 5 * interval,
    items: [{ ...cart.items[0], quantity: 2 }],
  };
  const results = await Promise.all([
    book(student, randomUUID(), purchase),
    book(student, randomUUID(), purchase),
  ]);
  expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  const success = results.find((r) => r.status === 201)!;
  for (const status of [200, 409])
    await api
      .patch(base + "/orders/" + success.body._id)
      .set(auth(owner))
      .send({ status: "CANCELLED_BY_STAFF", reason: "Out of stock" })
      .expect(status);
  expect(
    (await api.get("/api/wallet").set(auth(student))).body.balancePaise,
  ).toBe(2000);
});
test("guest hold consumes capacity, private tracking, late settlement and duplicate success", async () => {
  const data = {
    ...cart,
    deadline: now + 6 * interval,
    items: [{ ...cart.items[0], quantity: 4 }],
  };
  const hold = () =>
    api
      .post(base + "/guest")
      .set("Idempotency-Key", randomUUID())
      .send(data);
  const a = (await hold().expect(201)).body;
  await hold().expect(409);
  await db().intents.updateOne(
    { _id: a.intentId },
    { $set: { expiresAt: Date.now() - minute } },
  );
  await tick();
  const pay = (i: string) => api.post("/api/simulator/" + i + "/pay").send({});
  expect((await pay(a.intentId)).body.state).toBe("REFUNDED");
  const b = (await hold().expect(201)).body;
  await Promise.all([pay(b.intentId), pay(b.intentId)]);
  await api.get("/api/guest/" + b.intentId).expect(403);
  const response = await api
    .get("/api/guest/" + b.intentId)
    .set("X-Tracking-Key", b.trackingKey)
    .expect(200);
  expect(response.body.order.status).toBe("ACCEPTED");
  expect(await db().orders.countDocuments({ deadline: data.deadline })).toBe(1);
});
test("40 simultaneous students compete for four remaining orders", async () => {
  const users = Array.from({ length: 40 }, (_, i) => ({
    ...student,
    email: i + "@campus.test",
    _id: randomUUID(),
    qr: randomUUID(),
    balance: 1000,
  }));
  await db().users.insertMany(users);
  const data = { ...cart, deadline: now + 10 * interval };
  const start = performance.now(),
    times: number[] = [];
  const results = await Promise.all(
    users.map(async (u) => {
      const r = await book(u, randomUUID(), data);
      times.push(performance.now() - start);
      return r;
    }),
  );
  console.log(
    "Local rush ms: p50",
    times[19].toFixed(1),
    "p95",
    times[37].toFixed(1),
    "total",
    times[39].toFixed(1),
  );
  expect(results.filter((r) => r.status === 201)).toHaveLength(4);
  expect(
    results.filter((r) => r.body.code === "SLOT_UNAVAILABLE"),
  ).toHaveLength(36);
  expect(await db().users.countDocuments({ balance: { $lt: 0 } })).toBe(0);
  expect(
    await db().ledger.countDocuments({
      userId: { $in: users.map((u) => u._id) },
    }),
  ).toBe(4);
}, 30000);
test("40 successful payments and live kitchen events during a rush", async () => {
  const users = Array.from({ length: 40 }, (_, i) => ({
    ...student,
    email: "rush" + i + "@campus.test",
    _id: randomUUID(),
    qr: randomUUID(),
    balance: 1000,
  }));
  await db().users.insertMany(users);
  const socket = client(
    "http://127.0.0.1:" + (server.address() as AddressInfo).port,
    { extraHeaders: auth(owner), transports: ["websocket"] },
  );
  try {
    await new Promise<void>((resolve) => socket.once("subscribed", resolve));
    const delays: number[] = [],
      requests: number[] = [];
    const events = new Promise<void>((resolve) =>
      socket.on("order:arrived", (e) => {
        delays.push(Date.now() - e.createdAt);
        if (delays.length === 40) resolve();
      }),
    );
    const orders = await Promise.all(
      users.map(async (u, n) => {
        const start = performance.now();
        const r = await book(u, randomUUID(), {
          ...cart,
          deadline: now + (15 + Math.floor(n / 4)) * interval,
        });
        requests.push(performance.now() - start);
        expect(r.status).toBe(201);
        return r.body;
      }),
    );
    await events;
    expect(new Set(orders.map((o) => o.token)).size).toBe(40);
    expect(
      await db().users.countDocuments({
        _id: { $in: users.map((u) => u._id) },
        balance: 0,
      }),
    ).toBe(40);
    for (const [metric, samples] of Object.entries({
      checkout: requests,
      kitchenEvent: delays,
    })) {
      samples.sort((a, b) => a - b);
      console.log(
        metric + " ms: p50",
        samples[19].toFixed(1),
        "p95",
        samples[37].toFixed(1),
        "max",
        samples[39].toFixed(1),
      );
    }
    expect(Math.max(...delays)).toBeLessThan(2000);
  } finally {
    socket.close();
  }
}, 20000);
test("owner boundaries, repricing, pause and capacity reductions", async () => {
  const juiceInvite = (
    await api
      .post("/api/shops")
      .set(auth(admin))
      .send({
        ownerEmail: student.email,
        name: "Juice",
        code: "JC",
        openMinute: 0,
        closeMinute: 1440,
        staffCount: 3,
        ordersPerSlot: 6,
        averageBasketWeight: 4,
        minThroughput: 2,
        maxThroughput: 60,
      })
      .expect(201)
  ).body;
  await api
    .post("/api/invitations/" + juiceInvite.invitationId)
    .set(auth(student))
    .send({ action: "accept" })
    .expect(200);
  const other = (await db().shops.findOne({ code: "JC" }))!;
  const path = "/api/shops/" + other._id;
  await api
    .get(path + "/queue")
    .set(auth(owner))
    .expect(403);
  await api
    .patch(path + "/settings")
    .set(auth(owner))
    .send({ ordersPerSlot: 10 })
    .expect(403);
  await api
    .patch(path + "/settings")
    .set(auth(student))
    .send({ ordersPerSlot: 10 })
    .expect(200);
  await api
    .post(path + "/quote")
    .send({ items: cart.items })
    .expect(409);
  const changed = await api
    .post(base + "/quote")
    .send({ items: [{ ...cart.items[0], pricePaise: 1 }] })
    .expect(409);
  expect(changed.body.code).toBe("PRICE_CHANGED");
  const adjust = (body: object) =>
    api
      .patch(base + "/capacity")
      .set(auth(owner))
      .send(body)
      .expect(200);
  await adjust({ action: "behind" });
  await adjust({ action: "behind" });
  expect((await api.get(base + "/slots")).body[0].effective).toBe(9);
  await adjust({ action: "pause", paused: true });
  await book(student).expect(409);
  await adjust({ action: "pause", paused: false });
});
test("simulator top-up replay credits once and order expiry does not refund", async () => {
  const u = await createUser({ ...credentials, email: "expiry@campus.test" });
  const intent = (
    await api
      .post("/api/wallet/intents")
      .set(auth(u))
      .set("Idempotency-Key", randomUUID())
      .send({ amountPaise: 1000 })
      .expect(201)
  ).body;
  for (let n = 0; n < 2; n++)
    await api
      .post("/api/simulator/" + intent._id + "/pay")
      .send({})
      .expect(200);
  expect((await api.get("/api/wallet").set(auth(u))).body.balancePaise).toBe(
    1000,
  );
  const o = (
    await book(u, randomUUID(), {
      ...cart,
      deadline: now + 30 * interval,
    }).expect(201)
  ).body;
  const path = base + "/orders/" + o._id;
  await api
    .patch(path)
    .set(auth(owner))
    .send({ status: "PREPARING" })
    .expect(200);
  const ready = await api
    .patch(path)
    .set(auth(owner))
    .send({ status: "READY" })
    .expect(200);
  expect(ready.body.expiresAt).toBe(o.deadline + interval);
  await db().orders.updateOne(
    { _id: o._id },
    { $set: { expiresAt: Date.now() - 1000 } },
  );
  await tick();
  expect((await api.get("/api/orders/" + o._id).set(auth(u))).body.status).toBe(
    "EXPIRED",
  );
  expect((await api.get("/api/wallet").set(auth(u))).body.balancePaise).toBe(0);
});
test("failed reservation releases workload, late capture reverses, invalid signature rejected", async () => {
  const data = { ...cart, deadline: now + 32 * interval };
  const h = await api
    .post(base + "/guest")
    .set("Idempotency-Key", randomUUID())
    .send(data)
    .expect(201);
  const path = "/api/simulator/" + h.body.intentId;
  await api
    .post("/api/simulator/webhook")
    .send({
      intentId: h.body.intentId,
      status: "paid",
      amount: h.body.amountPaise,
    })
    .expect(403);
  await api
    .post(path + "/fail")
    .send({})
    .expect(200, { state: "FAILED" });
  expect(
    (await api.get(base + "/slots")).body.find(
      (s: { deadline: number }) => s.deadline === data.deadline,
    ).reserved,
  ).toBe(0);
  await api
    .post(path + "/pay")
    .send({})
    .expect(200, { state: "REFUNDED" });
});
test("partial refund preserves token, rejects repeats and closure reverses only the balance", async () => {
  const u = await createUser({ ...credentials, email: "partial@campus.test" });
  await db().users.updateOne({ _id: u._id }, { $set: { balance: 5000 } });
  const data = {
    deadline: now + 35 * interval,
    items: [{ ...cart.items[0], quantity: 3 }],
  };
  const o = (await book(u, randomUUID(), data).expect(201)).body;
  const path = base + "/orders/" + o._id;
  await api
    .patch(path)
    .set(auth(owner))
    .send({ status: "PREPARING" })
    .expect(200);
  const key = randomUUID();
  const adjust = (action: string, quantity: number, k: string = randomUUID()) =>
    api
      .post(path + "/adjust")
      .set(auth(owner))
      .set("Idempotency-Key", k)
      .send({
        itemId: data.items[0].itemId,
        action,
        quantity,
        reason: "stock",
      });
  await adjust("finish", 1).expect(200);
  await adjust("refund", 3).expect(409);
  for (let n = 0; n < 2; n++)
    expect((await adjust("refund", 1, key).expect(200)).body).toMatchObject({
      token: o.token,
      weight: 8,
      totalPaise: 2000,
      status: "PREPARING",
    });
  expect((await db().users.findOne({ _id: u._id }))!.balance).toBe(3000);
  await api.patch(path).set(auth(owner)).send({ status: "READY" }).expect(200);
  const closeKey = randomUUID();
  const close = (user: User) =>
    api
      .post(base + "/close")
      .set(auth(user))
      .set("Idempotency-Key", closeKey)
      .send({ reason: "power cut", refundReady: true });
  await close(u).expect(403);
  await close(owner).expect(200);
  await close(owner).expect(200);
  expect((await db().users.findOne({ _id: u._id }))!.balance).toBe(5000);
  expect(await db().ledger.countDocuments({ ref: o._id, kind: "refund" })).toBe(
    2,
  );
  expect((await api.get(base + "/board")).body.tokens).not.toContain(o.token);
  await api
    .patch(base + "/capacity")
    .set(auth(owner))
    .send({ action: "pause", paused: false })
    .expect(200);
});
test("reconciliation recovers a dropped guest callback just once", async () => {
  const h = await api
    .post(base + "/guest")
    .set("Idempotency-Key", randomUUID())
    .send({ ...cart, deadline: now + 40 * interval })
    .expect(201);
  await api
    .post("/api/simulator/" + h.body.intentId + "/delay")
    .send({})
    .expect(200);
  await tick();
  await tick();
  expect(
    await db().orders.countDocuments({ deadline: now + 40 * interval }),
  ).toBe(1);
});
test("guest refund can fail, be retried by its owner and settle only once", async () => {
  const o = await db().orders.findOne({ deadline: now + 40 * interval });
  const r = (
    await api
      .patch(base + "/orders/" + o!._id)
      .set(auth(owner))
      .send({ status: "CANCELLED_BY_STAFF", reason: "No stock" })
      .expect(200)
  ).body.refunds[0];
  expect(r.state).toBe("PENDING");
  const path = "/api/simulator/refund/" + o!._id + "/" + r.id;
  await api.post(path).set(auth(student)).send({ action: "fail" }).expect(403);
  await api
    .post(path)
    .set(auth(owner))
    .send({ action: "fail" })
    .expect(200, { state: "FAILED" });
  await tick();
  expect((await db().intents.findOne({ orderId: o!._id }))?.state).toBe("PAID");
  await api
    .post(path)
    .set(auth(owner))
    .send({ action: "retry" })
    .expect(200, { state: "PENDING" });
  await tick();
  await tick();
  expect(await db().intents.findOne({ orderId: o!._id })).toMatchObject({
    state: "REFUNDED",
    refunded: r.amount,
  });
});
test("cash counts preserve differences and are retry safe", async () => {
  const key = randomUUID();
  const total = (await api.get("/api/counter/today").set(auth(counter))).body
    .total;
  for (let i = 0; i < 2; i++)
    await api
      .post("/api/counter/count")
      .set(auth(counter))
      .set("Idempotency-Key", key)
      .send({ counted: total + 200 })
      .expect(200, { counted: total + 200, expected: total, difference: 200 });
  expect(await db().audit.countDocuments({ action: "CASH_COUNT" })).toBe(1);
});
test("owners configure hours and basket assumptions, alternative shops quote whole quantities", async () => {
  const other = await db().shops.findOne({ code: "JC" });
  const path = "/api/shops/" + other!._id;
  await api
    .patch(path + "/settings")
    .set(auth(student))
    .send({
      openMinute: 480,
      closeMinute: 1080,
      averageBasketWeight: 5,
      ordersPerSlot: 6,
    })
    .expect(200);
  await api
    .patch(path + "/settings")
    .set(auth(student))
    .send({ openMinute: 1110 })
    .expect(400);
  await api
    .post(path + "/menu")
    .set(auth(student))
    .send({
      name: "Dosa",
      pricePaise: 1200,
      category: "Breakfast",
      available: true,
      prepWeight: 3,
    })
    .expect(201);
  const result = await api
    .post(base + "/quote")
    .send({ items: [{ ...cart.items[0], quantity: 2 }] })
    .expect(200);
  expect(result.body.alternatives[0]).toMatchObject({
    total: 2400,
    items: [{ quantity: 2 }],
  });
  const custom = await api
    .patch(path + "/capacity")
    .set(auth(student))
    .send({ action: "behind", percent: 50, slots: 3 })
    .expect(200);
  expect(custom.body.slots).toBe(3);
  expect(
    (await api.get(path + "/slots")).body
      .slice(0, 4)
      .map((t: { effective: number }) => t.effective),
  ).toEqual([12, 12, 12, 24]);
});
test("shop application, staff access changes, suspension and campus reporting", async () => {
  const applicant = await createUser({
    ...credentials,
    email: "apply@campus.test",
  });
  await api
    .post("/api/shop-requests")
    .set(auth(applicant))
    .send({ name: "New cafe" })
    .expect(200);
  const decision = "/api/admin/requests/" + applicant._id;
  await api
    .post(decision)
    .set(auth(applicant))
    .send({ code: "NC" })
    .expect(403);
  await api.post(decision).set(auth(admin)).send({ code: "NC" }).expect(200);
  const pending = (
    await api.get("/api/invitations").set(auth(applicant)).expect(200)
  ).body;
  expect(pending[0].role).toBe("owner");
  expect(await db().shops.findOne({ code: "NC" })).toBeNull();
  await api
    .post("/api/invitations/" + pending[0]._id)
    .set(auth(applicant))
    .send({ action: "accept" })
    .expect(200);
  const s = await db().shops.findOne({ code: "NC" });
  expect(s?.paused).toBe(true);
  const path = "/api/shops/" + s!._id;
  const issued = await api
    .post(path + "/staff")
    .set(auth(applicant))
    .send({ email: owner.email })
    .expect(201);
  const respond = "/api/invitations/" + issued.body.invitationId;
  await api
    .get(path + "/queue")
    .set(auth(owner))
    .expect(403);
  await api
    .post(respond)
    .set(auth(student))
    .send({ action: "accept" })
    .expect(404);
  const race = await Promise.all(
    [1, 2].map(() =>
      api.post(respond).set(auth(owner)).send({ action: "accept" }),
    ),
  );
  expect(race.map((r) => r.status).sort()).toEqual([200, 404]);
  await api
    .get(path + "/queue")
    .set(auth(owner))
    .expect(200);
  await api
    .delete(path + "/staff/" + owner._id)
    .set(auth(applicant))
    .send({})
    .expect(200);
  await api
    .get(path + "/queue")
    .set(auth(owner))
    .expect(401);
  owner = (await db().users.findOne({ _id: owner._id }))!;
  await api
    .get(path + "/queue")
    .set(auth(owner))
    .expect(403);
  await api
    .patch("/api/admin/shops/" + s!._id)
    .set(auth(admin))
    .send({ suspended: true, reason: "maintenance" })
    .expect(200);
  await api
    .patch(path + "/capacity")
    .set(auth(applicant))
    .send({ action: "pause", paused: false })
    .expect(409);
  await api.get("/api/admin/report").set(auth(applicant)).expect(403);
  const report = (
    await api.get("/api/admin/report?days=7").set(auth(admin)).expect(200)
  ).body;
  expect(report.data.find((x: Shop) => x.name === "New cafe").suspended).toBe(
    true,
  );
  expect(
    report.data.find((x: Shop) => x.name === "Campus").refunded,
  ).toBeGreaterThan(0);
  expect(
    (await api.get("/api/admin/people").set(auth(admin))).text,
  ).not.toContain("passwordHash");
});
test("one code cannot cross contacts or purposes, and only one concurrent redemption wins", async () => {
  const email = "race@campus.test";
  const user = await createUser({ ...credentials, email });
  const { body } = await api
    .post("/api/auth/challenge")
    .send({ email, purpose: "recover" })
    .expect(200);
  const reset = { ...credentials, email, code: body.previewCode };
  await api
    .post("/api/auth/register")
    .send({ ...reset, registerNo: "RACE123" })
    .expect(403);
  await api
    .post("/api/auth/recover")
    .send({ ...reset, email: "another@campus.test" })
    .expect(403);
  const results = await Promise.all(
    [1, 2].map(() => api.post("/api/auth/recover").send(reset)),
  );
  expect(results.map((r) => r.status).sort()).toEqual([204, 403]);
  expect((await db().users.findOne({ _id: user._id }))?.version).toBe(1);
});

test("mailbox recovery is single-use, expires and revokes previously issued cookies", async () => {
  const email = "reset@campus.test",
    user = await createUser({ ...credentials, email }),
    form = { email, purpose: "recover" };
  const code = (await api.post("/api/auth/challenge").send(form).expect(200))
    .body.previewCode;
  await api.post("/api/auth/challenge").send(form).expect(429);
  const body = { email, code, password: "changed-password", pin: "8729" };
  await api
    .post("/api/auth/recover")
    .send({ ...body, code: code === "000000" ? "000001" : "000000" })
    .expect(403);
  await api.post("/api/auth/recover").send(body).expect(204);
  await api.post("/api/auth/recover").send(body).expect(403);
  await api.get("/api/me").set(auth(user)).expect(401);
  const agent = supertest.agent(server);
  await agent
    .post("/api/auth/login")
    .send({ email, password: body.password })
    .expect(200);
  const signed = auth((await db().users.findOne({ email }))!);
  await agent.post("/api/auth/logout").send({}).expect(204);
  await api.get("/api/me").set(signed).expect(401);
  const other = "expired@campus.test";
  const next = (
    await api
      .post("/api/auth/challenge")
      .send({ ...form, email: other })
      .expect(200)
  ).body.previewCode;
  await db().challenges.updateOne(
    { _id: "recover:" + other },
    { $set: { expires: new Date(0) } },
  );
  await api
    .post("/api/auth/recover")
    .send({ ...body, email: other, code: next })
    .expect(403);
});
test("repeated lunch waves across three shops deliver every token and kitchen update", async () => {
  const shops = ["WA", "WB", "WC"].map((code) => ({
    ...shop,
    _id: randomUUID(),
    code,
    paused: false,
    throughput: 60,
    boosts: {},
    reductions: {},
  }));
  await db().shops.insertMany(shops);
  const foods = shops.map((s) => ({
    _id: randomUUID(),
    shopId: s._id,
    name: "Tea",
    category: "Drinks",
    pricePaise: 1000,
    prepWeight: 2,
    available: true,
  }));
  await db().menu.insertMany(foods);
  const users = Array.from({ length: 120 }, (_, i) => ({
    ...student,
    _id: randomUUID(),
    email: "wave" + i + "@campus.test",
    qr: randomUUID(),
    balance: 1000,
  }));
  await db().users.insertMany(users);
  const socket = client(
    "http://127.0.0.1:" + (server.address() as AddressInfo).port,
    { extraHeaders: auth(owner), transports: ["websocket"] },
  );
  try {
    await new Promise<void>((resolve) => socket.once("subscribed", resolve));
    const delays = new Map<string, number>(),
      tokens = new Set<string>();
    const done = new Promise<void>((resolve) =>
      socket.on("order:arrived", (e) => {
        delays.set(e.orderId, Date.now() - e.createdAt);
        if (delays.size === users.length) resolve();
      }),
    );
    for (let burst = 0; burst < 5; burst++) {
      await Promise.all(
        users.slice(24 * burst, 24 * burst + 24).map(async (u, i) => {
          const m = foods[i % 3];
          const r = await api
            .post("/api/shops/" + m.shopId + "/orders")
            .set(auth(u))
            .set("Idempotency-Key", randomUUID())
            .send({
              deadline: now + (burst + 4) * interval,
              pin: "1234",
              items: [{ itemId: m._id, quantity: 1, pricePaise: 1000 }],
            })
            .expect(201);
          tokens.add(r.body.token);
        }),
      );
    }
    await done;
    expect(tokens.size).toBe(120);
    expect(Math.max(...delays.values())).toBeLessThan(2000);
    expect(
      await db().users.countDocuments({
        _id: { $in: users.map((u) => u._id) },
        balance: 0,
      }),
    ).toBe(120);
    console.log(
      "120 orders kitchen p95 ms",
      [...delays.values()].sort((a, b) => a - b)[113],
    );
  } finally {
    socket.close();
  }
}, 45000);

test("campus invites can be cancelled, declined or expired, and admin access requires enrollment", async () => {
  const target = await createUser({
    ...credentials,
    email: "invited@campus.test",
  });
  const path = "/api/admin/people/" + target._id;
  const issue = async (role: string) => {
    const result = await api
      .patch(path)
      .set(auth(admin))
      .send({ role })
      .expect(201);
    return "/api/invitations/" + result.body.invitationId;
  };
  const respond = (url: string, actor: User, action: string) =>
    api.post(url).set(auth(actor)).send({ action });
  await api
    .patch(path)
    .set(auth(student))
    .send({ role: "counter" })
    .expect(403);
  const cancelled = await issue("counter");
  await respond(cancelled, target, "cancel").expect(404);
  await respond(cancelled, admin, "cancel").expect(200);
  await respond(cancelled, target, "accept").expect(404);
  const declined = await issue("counter");
  await respond(declined, target, "decline").expect(200);
  await respond(declined, target, "accept").expect(404);
  const expired = await issue("counter");
  await db().invitations.updateOne(
    { recipientId: target._id },
    { $set: { expires: new Date(0) } },
  );
  await respond(expired, target, "accept").expect(404);
  const privileged = await issue("admin");
  await respond(privileged, target, "accept").expect(403);
  expect((await db().users.findOne({ _id: target._id }))?.role).toBe("student");
  await respond(privileged, admin, "cancel").expect(200);
  const cashier = await issue("counter");
  await respond(cashier, target, "accept").expect(200);
  await api.get("/api/me").set(auth(target)).expect(401);
  const promoted = (await db().users.findOne({ _id: target._id }))!;
  await api.get("/api/counter/today").set(auth(promoted)).expect(200);
  await api.patch(path).set(auth(admin)).send({ role: "student" }).expect(200);
  await api.get("/api/counter/today").set(auth(promoted)).expect(401);
}, 15000);

test("campus staff cannot see or assign accounts and shop permissions across tenants", async () => {
  const other = await createUser({
    ...credentials,
    email: "remote@other.test",
    tenantId: "other",
  });
  const directory = await api
    .get("/api/admin/people")
    .set(auth(admin))
    .expect(200);
  expect(directory.text).not.toContain(other.email);
  await api
    .patch("/api/admin/people/" + other._id)
    .set(auth(admin))
    .send({ role: "counter" })
    .expect(404);
  await api
    .post(base + "/staff")
    .set(auth(owner))
    .send({ email: other.email })
    .expect(404);
  const foreignShop = {
    ...shop,
    _id: randomUUID(),
    code: "EXT",
    tenantId: "other",
    ownerId: other._id,
    kitchen: [owner._id],
  };
  await db().shops.insertOne(foreignShop);
  const path = "/api/shops/" + foreignShop._id;
  await api
    .get(path + "/queue")
    .set(auth(owner))
    .expect(403);
  await api
    .get(path + "/staff")
    .set(auth(admin))
    .expect(403);
  await api
    .patch("/api/admin/shops/" + foreignShop._id)
    .set(auth(admin))
    .send({ suspended: true, reason: "test" })
    .expect(403);
  expect((await api.get("/api/session").set(auth(owner))).text).not.toContain(
    foreignShop._id,
  );
});
