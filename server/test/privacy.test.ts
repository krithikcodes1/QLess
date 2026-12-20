import { randomUUID } from "node:crypto";
import { beforeAll, afterAll, expect, test } from "vitest";
import mongoose from "mongoose";
import request from "supertest";
import { testReplica } from "./replica.ts";
import { createApp } from "../src/app.ts";
import {
  cookie,
  createUser,
  SESSION_SECONDS,
  type Config,
} from "../src/auth.ts";
import { db, connect, type User } from "../src/db.ts";
import { generateMfaOtp, newAuthenticatorKey } from "../src/mfa.ts";
import { expirePrivateData } from "../src/privacy.ts";
import { formatStructuredLog } from "../src/infra.ts";

const cfg: Config = {
  secret: randomUUID(),
  origin: "http://localhost:5173",
  domain: "campus.test",
  secure: false,
  simulator: true,
  demo: true,
};
const { app, io } = createApp(cfg);
const api = request(app);
const own = "/api/privacy/deletions";
const queue = "/api/admin/privacy/deletions";
const credentials = { password: randomUUID(), pin: "1234" };
const login = (u: User) => ({ Cookie: cookie(cfg, u).split(";")[0] });
let replica: Awaited<ReturnType<typeof testReplica>>;
let student: User, admin: User, other: User, foreign: User;
beforeAll(async () => {
  replica = await testReplica();
  await connect(replica.getUri("privacy"));
  student = await createUser({ ...credentials, email: "student@campus.test" });
  other = await createUser({ ...credentials, email: "other@campus.test" });
  admin = await createUser(
    { ...credentials, email: "admin@campus.test" },
    "admin",
  );
  foreign = await createUser(
    { ...credentials, email: "admin@other.test", tenantId: "other" },
    "admin",
  );
}, 60000);
afterAll(async () => {
  await io.close();
  await mongoose.disconnect();
  await replica?.stop();
});

test("redacts nested credentials, contacts, session details and support text while keeping counts", () => {
  const line = formatStructuredLog("warn", "test", {
    count: 3,
    entries: [
      {
        User_Email: "private",
        "user-agent": "private",
        ip: "private",
        phone: "private",
        deliveredTo: "private",
        registerNo: "private",
        description: "private",
        outcome: "private",
        api_key: "private",
        jwt_secret: "private",
        pendingMfa: { secret: "private" },
      },
    ],
  });
  expect(line).not.toContain("private");
  expect(JSON.parse(line).count).toBe(3);
});

test("deletion intake verifies ownership, serializes duplicates and confines review to campus admins", async () => {
  const actor = login(student),
    reviewer = login(admin);
  const body = { password: credentials.password };
  await api.get(own).expect(401);
  await api.post(own).set(actor).send({ password: "bad-password" }).expect(401);
  await api
    .post(own)
    .set(actor)
    .send({ ...body, userId: other._id })
    .expect(400);
  const results = await Promise.all(
    [1, 2].map(() => api.post(own).set(actor).send(body)),
  );
  expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  const record = results.find((r) => r.status === 201)!.body;
  const route = queue + "/" + record._id;
  expect(record).not.toHaveProperty("email");
  expect((await api.get(own).set(login(other))).body).toBeNull();
  await api
    .delete(own + "/" + record._id)
    .set(login(other))
    .send({})
    .expect(404);
  await api.get(queue).set(actor).expect(403);
  expect((await api.get(queue).set(login(foreign))).body).toEqual([]);
  await api
    .patch(route)
    .set(login(foreign))
    .send({ status: "reviewing" })
    .expect(404);
  expect((await api.get(queue).set(reviewer)).body).toEqual([record]);
  const decision = {
    status: "closed",
    outcome: "Retained pending a refund review.",
  };
  await api.patch(route).set(reviewer).send(decision).expect(404);
  await api
    .patch(route)
    .set(reviewer)
    .send({ status: "reviewing" })
    .expect(200);
  await api
    .delete(own + "/" + record._id)
    .set(actor)
    .send({})
    .expect(404);
  await api.patch(route).set(reviewer).send({ status: "closed" }).expect(400);
  await api.patch(route).set(reviewer).send(decision).expect(200);
  expect((await api.get(own).set(actor)).body).toMatchObject(decision);
  expect((await api.get(queue).set(reviewer)).body).toEqual([]);
  const events = await db()
    .audit.find({ "detail.requestId": record._id })
    .toArray();
  expect(events).toHaveLength(3);
  expect(JSON.stringify(events)).not.toContain(decision.outcome);
  expect(await db().users.findOne({ _id: student._id })).toEqual(student);
});

test("an admin may withdraw their own pending request but cannot review it", async () => {
  const actor = login(admin);
  const r = await api
    .post(own)
    .set(actor)
    .send({ password: credentials.password })
    .expect(201);
  await api
    .patch(queue + "/" + r.body._id)
    .set(actor)
    .send({ status: "reviewing" })
    .expect(404);
  await api
    .delete(own + "/" + r.body._id)
    .set(actor)
    .send({})
    .expect(204);
  expect((await api.get(own).set(actor)).body.status).toBe("withdrawn");
});

test("an enrolled account must also provide a fresh authenticator code", async () => {
  const secret = newAuthenticatorKey();
  await db().users.updateOne(
    { _id: other._id },
    { $set: { mfaEnabled: true, mfaMethod: "totp", mfaSecret: secret } },
  );
  const actor = login(other);
  await api
    .post(own)
    .set(actor)
    .send({ password: credentials.password })
    .expect(401);
  const body = {
    password: credentials.password,
    mfaCode: generateMfaOtp(secret),
  };
  const r = await api.post(own).set(actor).send(body).expect(201);
  await api
    .delete(own + "/" + r.body._id)
    .set(actor)
    .send({})
    .expect(204);
  await api.post(own).set(actor).send(body).expect(401);
});

test("maintenance clears only expired session records and pending MFA enrollment", async () => {
  const now = Date.now(),
    cutoff = now - SESSION_SECONDS * 1000;
  const session = {
    tenantId: "main",
    userId: student._id,
    lastSeen: now,
    ip: "loopback",
    device: "test",
  };
  await db().sessions.insertMany([
    { ...session, _id: "expired", createdAt: cutoff },
    { ...session, _id: "active", createdAt: cutoff + 1 },
  ]);
  for (const [user, expires] of [
    [student, now],
    [admin, now + 1],
  ] as const) {
    await db().users.updateOne(
      { _id: user._id },
      { $set: { pendingMfa: { secret: "synthetic", expires } } },
    );
  }
  await expirePrivateData(now);
  await expirePrivateData(now);
  expect(await db().sessions.distinct("_id")).toEqual(["active"]);
  expect(
    (await db().users.findOne({ _id: student._id }))?.pendingMfa,
  ).toBeUndefined();
  expect(
    (await db().users.findOne({ _id: admin._id }))?.pendingMfa,
  ).toBeDefined();
  expect(await db().users.countDocuments()).toBe(4);
});

test("campus order views follow shop membership even for orders without tenant fields", async () => {
  const localId = randomUUID(),
    remoteId = randomUUID();
  const base = {
    name: "Campus café",
    ownerId: admin._id,
    kitchen: [],
    paused: false,
    openMinute: 0,
    closeMinute: 1440,
    staffCount: 1,
    ordersPerSlot: 1,
    averageBasketWeight: 5,
    minThroughput: 1,
    maxThroughput: 20,
    throughput: 5,
    learningSince: Date.now(),
    revision: 0,
    reductions: {},
    boosts: {},
  };
  await db().shops.insertMany([
    { ...base, _id: localId, code: "AA" },
    {
      ...base,
      _id: remoteId,
      code: "BB",
      tenantId: "other",
      ownerId: foreign._id,
    },
  ]);
  const order = {
    day: "2026-12-20",
    deadline: Date.now() + 600000,
    createdAt: Date.now(),
    items: [],
    weight: 0,
    totalPaise: 0,
    status: "ACCEPTED" as const,
    history: [],
  };
  await db().orders.insertMany([
    {
      ...order,
      _id: randomUUID(),
      shopId: localId,
      customerId: student._id,
      token: "AA-001",
    },
    {
      ...order,
      _id: randomUUID(),
      shopId: localId,
      customerId: other._id,
      token: "AA-002",
    },
    {
      ...order,
      _id: randomUUID(),
      shopId: remoteId,
      customerId: foreign._id,
      token: "BB-001",
    },
  ]);
  const tokens = async (user: User) =>
    (await api.get("/api/tenant/orders").set(login(user)).expect(200)).body
      .map((row: { token: string }) => row.token)
      .sort();
  expect(await tokens(admin)).toEqual(["AA-001", "AA-002"]);
  expect(await tokens(student)).toEqual(["AA-001"]);
  expect(await tokens(foreign)).toEqual(["BB-001"]);
});
