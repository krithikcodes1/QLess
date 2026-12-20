import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import mongoose from "mongoose";
import request from "supertest";
import { start } from "../src/main.ts";
import { createApp } from "../src/app.ts";
import { createUser, cookie, type Config } from "../src/auth.ts";
import { db, connect } from "../src/db.ts";
import { bindDatabase, verifyStagingAccounts } from "../src/environment.ts";
import { migrateMfa } from "../src/migrate-mfa.ts";
import { generateMfaOtp, newAuthenticatorKey } from "../src/mfa.ts";
import {
  protectSeed,
  readSeed,
  mfaStorageKey,
  verifyMfaStorage,
} from "../src/mfa-storage.ts";
import { testReplica } from "./replica.ts";

const key = randomBytes(32);
const domain = "fixtures.campus.example";
const cfg: Config = {
  secret: randomUUID(),
  domain,
  mfaKey: key,
  origin: "https://staging.campus.example",
  secure: true,
  simulator: false,
  staging: true,
  relay: { url: "https://relay.example", token: randomUUID() },
};
const { app, io } = createApp(cfg);
const api = request(app);
const credentials = { password: randomUUID(), pin: "1234" };
let replica: Awaited<ReturnType<typeof testReplica>>;
beforeAll(async () => {
  replica = await testReplica();
  await connect(replica.getUri("release"), () => bindDatabase("staging"));
}, 60000);
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
afterAll(async () => {
  await io.close();
  await mongoose.disconnect();
  await replica?.stop();
});
const setCookie = (response: request.Response) =>
  response.headers["set-cookie"][0].split(";")[0];

test("hosted keys are required, unique to their purpose and bound to account and campus", () => {
  const hex = key.toString("hex");
  for (const invalid of ["", "invalid", "0".repeat(64), hex])
    expect(() => mfaStorageKey(invalid, hex)).toThrow();
  expect(mfaStorageKey(hex, cfg.secret)).toEqual(key);
  const user = { _id: "one", tenantId: "main" };
  const seed = newAuthenticatorKey();
  const stored = protectSeed(user, seed, key);
  expect(stored).not.toContain(seed);
  expect(protectSeed(user, seed, key)).not.toEqual(stored);
  expect(readSeed(user, stored, key)).toBe(seed);
  expect(() => readSeed({ ...user, _id: "two" }, stored, key)).toThrow();
  expect(() => readSeed({ ...user, tenantId: "other" }, stored, key)).toThrow();
  expect(() => readSeed(user, seed, key)).toThrow();
  expect(() => readSeed(user, stored, randomBytes(32))).toThrow();
});

test("staging refuses a database reclassification, production contacts and simulator endpoints", async () => {
  await expect(bindDatabase("live")).rejects.toThrow("mismatch");
  vi.stubEnv("RAZORPAY_KEY_SECRET", "");
  const delivery = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("unexpected delivery"));
  for (const body of [
    { email: "student@campus.example", purpose: "register" },
    { email: "student@campus.example", purpose: "recover" },
    { phone: "+919999999999", purpose: "recover" },
  ])
    await api.post("/api/auth/challenge").send(body).expect(403);
  expect(delivery).not.toHaveBeenCalled();
  await api.post("/api/auth/demo").send({ account: "admin" }).expect(404);
  await api.post("/api/simulator/webhook").send({}).expect(404);
  await api
    .post("/api/payments/webhook")
    .send({
      eventId: "example-event",
      intentId: randomUUID(),
      amount: 10,
      status: "paid",
    })
    .expect(503);
  expect(await db().paymentEvents.countDocuments()).toBe(0);
  const foreign = await createUser({
    ...credentials,
    email: "outside@campus.example",
  });
  await expect(verifyStagingAccounts(domain)).rejects.toThrow("test domain");
  await db().users.deleteOne({ _id: foreign._id });
  await verifyStagingAccounts(domain);
});

test("non-demo registration and recovery require delivered codes and revoke every previous session", async () => {
  const email = "student@" + domain;
  const delivery = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(null, { status: 202 }));
  const issue = async (purpose: string) => {
    const r = await api
      .post("/api/auth/challenge")
      .send({ email, purpose })
      .expect(200);
    expect(r.body).toEqual({
      sent: true,
      deliveredTo: email,
      channel: "email",
    });
    return JSON.parse(String(delivery.mock.calls.at(-1)![1]!.body)).code;
  };
  const code = await issue("register");
  const signup = { email, ...credentials, code, registerNo: "TEST100" };
  await api
    .post("/api/auth/register")
    .send({ ...signup, role: "admin" })
    .expect(403);
  const registered = await api
    .post("/api/auth/register")
    .send(signup)
    .expect(201);
  const first = setCookie(registered);
  const another = setCookie(
    await api
      .post("/api/auth/login")
      .send({ email, password: credentials.password })
      .expect(200),
  );
  const user = (await db().users.findOne({ email }))!;
  await api
    .get("/api/me")
    .set("Cookie", cookie(cfg, user).split(";")[0])
    .expect(401);
  await api.get("/api/me").set("Cookie", first).expect(200);
  const recovery = {
    email,
    password: randomUUID(),
    pin: "4578",
    code: await issue("recover"),
  };
  await api.post("/api/auth/recover").send(recovery).expect(204);
  await api.post("/api/auth/recover").send(recovery).expect(403);
  for (const session of [first, another])
    await api.get("/api/me").set("Cookie", session).expect(401);
  expect(
    await db().sessions.countDocuments({ userId: user._id, revoked: true }),
  ).toBe(2);
  const fresh = setCookie(
    await api
      .post("/api/auth/login")
      .send({ email, password: recovery.password })
      .expect(200),
  );
  await api.post("/api/auth/logout").set("Cookie", fresh).send({}).expect(204);
  expect(
    await db().sessions.countDocuments({ userId: user._id, revoked: false }),
  ).toBe(0);
});

test("hosted administrator setup stores encrypted pending and enrolled seeds and rejects replay", async () => {
  const email = "admin@" + domain;
  const user = await createUser({ email, ...credentials }, "admin");
  const login = (mfaCode?: string) =>
    api
      .post("/api/auth/login")
      .send({ email, password: credentials.password, mfaCode });
  const first = await login().expect(202);
  expect(first.headers["set-cookie"]).toBeUndefined();
  const seed = first.body.enrollment.secret;
  const pending = (await db().users.findOne({ _id: user._id }))!.pendingMfa!;
  expect(pending.secret).not.toBe(seed);
  expect(readSeed(user, pending.secret, key)).toBe(seed);
  const code = generateMfaOtp(seed);
  const verified = await login(code).expect(200);
  expect(verified.headers["set-cookie"][0]).toContain("Secure");
  expect(JSON.stringify(verified.body)).not.toContain(seed);
  const enrolled = (await db().users.findOne({ _id: user._id }))!;
  expect(enrolled.pendingMfa).toBeUndefined();
  expect(readSeed(user, enrolled.mfaSecret!, key)).toBe(seed);
  await api
    .get("/api/admin/people")
    .set("Cookie", setCookie(verified))
    .expect(200);
  await login(code).expect(401);
  await verifyMfaStorage(key);
  await expect(verifyMfaStorage(randomBytes(32))).rejects.toThrow();
});

test("offline migration checks ownership, preserves enrollments, revokes sessions and can safely repeat", async () => {
  const user = await createUser({ ...credentials, email: "old@" + domain });
  const seed = newAuthenticatorKey();
  await db().users.updateOne(
    { _id: user._id },
    { $set: { mfaEnabled: true, mfaMethod: "totp", mfaSecret: seed } },
  );
  await db().sessions.insertOne({
    _id: randomUUID(),
    userId: user._id,
    tenantId: "main",
    device: "fixture",
    ip: "loopback",
    createdAt: Date.now(),
    lastSeen: Date.now(),
  });
  await expect(migrateMfa("live", key, true)).rejects.toThrow("marker");
  await expect(verifyMfaStorage(key)).rejects.toThrow("migration");
  expect(await migrateMfa("staging", key)).toEqual({
    apply: false,
    accounts: 1,
  });
  expect((await db().users.findOne({ _id: user._id }))!.mfaSecret).toBe(seed);
  expect(await migrateMfa("staging", key, true)).toEqual({
    apply: true,
    accounts: 1,
  });
  expect(await migrateMfa("staging", key, true)).toEqual({
    apply: true,
    accounts: 0,
  });
  const updated = (await db().users.findOne({ _id: user._id }))!;
  expect(updated.version).toBe(1);
  expect(readSeed(updated, updated.mfaSecret!, key)).toBe(seed);
  expect((await db().sessions.findOne({ userId: user._id }))!.revoked).toBe(
    true,
  );
  expect(
    await db().audit.countDocuments({ action: "MFA_STORAGE_MIGRATION" }),
  ).toBe(1);
});

test("a hosted server refuses insecure runtime overrides before database access", async () => {
  for (const override of [
    { mfaKey: undefined },
    { simulator: true },
    { secure: false },
    { demo: true },
    { localEmail: true },
    { origin: "https://staging.campus.example/path" },
    { origin: "http://staging.campus.example" },
  ]) {
    await expect(
      start("unused", { ...cfg, ...override }, "staging"),
    ).rejects.toThrow(/Hosted|Demo|Open email/);
  }
});
test("a legacy account blocks conversion without resetting any factor", async () => {
  const user = await createUser({ ...credentials, email: "legacy@" + domain });
  await db().users.updateOne(
    { _id: user._id },
    { $set: { mfaEnabled: true, mfaSecret: "legacy" } },
  );
  try {
    await expect(migrateMfa("staging", key, true)).rejects.toThrow(
      "Legacy MFA",
    );
    await expect(verifyMfaStorage(key)).rejects.toThrow("legacy MFA");
    expect((await db().users.findOne({ _id: user._id }))?.mfaEnabled).toBe(
      true,
    );
  } finally {
    await db().users.deleteOne({ _id: user._id });
  }
});
