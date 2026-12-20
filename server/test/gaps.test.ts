import { generateMfaOtp } from "../src/mfa.ts";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { testReplica } from "./replica.ts";
import type { MongoMemoryReplSet } from "mongodb-memory-server-core";
import { createApp } from "../src/app.ts";
import { connect, db } from "../src/db.ts";
import { seed } from "../src/seed.ts";
import { createUser, type Config } from "../src/auth.ts";
import { redactSensitive, withDistributedLock } from "../src/infra.ts";
import { paymentSignature } from "../src/payments.ts";

let repl: MongoMemoryReplSet;
let app: ReturnType<typeof createApp>["app"];
const cfg: Config = {
  secret: "test-secret-key-at-least-32-characters-long",
  domain: "campus.test",
  origin: "http://localhost:5173",
  secure: false,
  simulator: true,
  demo: true,
};

describe("Production Readiness Gaps Verification", () => {
  let adminAgent: ReturnType<typeof request.agent>;
  let studentAgent: ReturnType<typeof request.agent>;
  let tenantBUserAgent: ReturnType<typeof request.agent>;

  beforeAll(async () => {
    repl = await testReplica();
    await connect(repl.getUri());
    await seed(cfg.domain);
    const created = createApp(cfg);
    app = created.app;

    adminAgent = request.agent(app);
    await adminAgent
      .post("/api/auth/demo")
      .set("Content-Type", "application/json")
      .send({ account: "admin" })
      .expect(200);

    studentAgent = request.agent(app);
    await studentAgent
      .post("/api/auth/demo")
      .set("Content-Type", "application/json")
      .send({ account: "student" })
      .expect(200);

    // Create an isolated Tenant B user
    await createUser(
      {
        email: "bob@north.edu",
        password: "Password123!",
        pin: "4321",
        tenantId: "north-campus",
      },
      "student",
    );
    tenantBUserAgent = request.agent(app);
    await tenantBUserAgent
      .post("/api/auth/login")
      .set("Content-Type", "application/json")
      .send({ email: "bob@north.edu", password: "Password123!" })
      .expect(200);
  }, 60000);

  afterAll(async () => {
    await mongoose.disconnect();
    await repl?.stop();
  });

  it("redacts sensitive credentials from structured logs", () => {
    const cleaned = redactSensitive({
      email: "a@campus.test",
      pin: "1234",
      password: "Password123!",
      nested: { pickupSecret: "abc", pickupCode: "xyz", ok: 42 },
    }) as any;
    expect(cleaned.email).toBe("[REDACTED]");
    expect(cleaned.pin).toBe("[REDACTED]");
    expect(cleaned.password).toBe("[REDACTED]");
    expect(cleaned.nested.pickupSecret).toBe("[REDACTED]");
    expect(cleaned.nested.pickupCode).toBe("[REDACTED]");
    expect(cleaned.nested.ok).toBe(42);
  });

  it("enforces distributed job lock so two workers do not run simultaneously", async () => {
    let running = 0;
    let maxConcurrent = 0;
    const job = async () => {
      running++;
      maxConcurrent = Math.max(maxConcurrent, running);
      await new Promise((r) => setTimeout(r, 40));
      running--;
      return "done";
    };

    const [r1, r2] = await Promise.all([
      withDistributedLock("test-lock", "worker-1", 5000, job),
      withDistributedLock("test-lock", "worker-2", 5000, job),
    ]);
    expect([r1.acquired, r2.acquired].filter(Boolean).length).toBe(1);
    expect(maxConcurrent).toBe(1);
  });

  it("verifies provider webhook signatures, deduplicates events, and tracks unmatched reconciliation", async () => {
    const body = {
      eventId: "evt_unmatched_001",
      intentId: "00000000-0000-4000-8000-000000000999",
      amount: 15000,
      status: "paid" as const,
    };

    // Invalid signature rejected
    await request(app)
      .post("/api/payments/webhook")
      .set("Content-Type", "application/json")
      .set("x-qless-signature", "bad-sig")
      .send(body)
      .expect(403);

    // Valid signature records unmatched event
    const sig = paymentSignature(cfg, {
      intentId: body.intentId,
      amount: body.amount,
      status: "paid",
    });
    const res1 = await request(app)
      .post("/api/payments/webhook")
      .set("Content-Type", "application/json")
      .set("x-qless-signature", sig)
      .send(body)
      .expect(200);
    expect(res1.body.unmatched).toBe(true);

    // Replay returns replay: true without duplicating
    const res2 = await request(app)
      .post("/api/payments/webhook")
      .set("Content-Type", "application/json")
      .set("x-qless-signature", sig)
      .send(body)
      .expect(200);
    expect(res2.body.replay).toBe(true);

    // Admin reconciliation sees & resolves the unmatched event
    const recon = await adminAgent.get("/api/admin/reconciliation").expect(200);
    expect(recon.body.unmatchedCount).toBe(1);

    await adminAgent
      .post(`/api/admin/reconciliation/${res1.body.event._id}/resolve`)
      .set("Content-Type", "application/json")
      .send({ note: "Refunded manually" })
      .expect(200);

    const reconAfter = await adminAgent.get("/api/admin/reconciliation").expect(200);
    expect(reconAfter.body.unmatchedCount).toBe(0);
  });

  it("isolates tenant data across universities", async () => {
    await adminAgent
      .post("/api/tenants")
      .set("Content-Type", "application/json")
      .send({
        name: "North Campus Tech",
        slug: "north-campus",
        allowedDomains: ["north.edu"],
        walletEnabled: false,
      })
      .expect(201);

    const mainShops = await studentAgent.get("/api/tenant/shops").expect(200);
    expect(mainShops.body.length).toBeGreaterThan(0);
    expect(mainShops.body[0]).not.toHaveProperty("ownerId");
    expect(mainShops.body[0]).not.toHaveProperty("kitchen");

    const northShops = await tenantBUserAgent.get("/api/tenant/shops").expect(200);
    expect(northShops.body.length).toBe(0);
  });

  it("supports session revocation, MFA setup, and staff offboarding", async () => {
    const credentials = {email:"enroll@campus.test",password:"Password123!"};
    await createUser({...credentials,pin:"1234"});
    const account = request.agent(app);
    await account.post("/api/auth/login").send(credentials).expect(200);
    const mfaRes = await account.post("/api/auth/mfa/setup")
      .send({password:credentials.password}).expect(200);
    expect(mfaRes.body.currentOtp).toBeUndefined();
    const code = generateMfaOtp(mfaRes.body.secret);
    await account.post("/api/auth/mfa/verify").send({code}).expect(200);
    await account.post("/api/auth/mfa/setup").send({password:credentials.password}).expect(409);
    await request(app).post("/api/auth/login").send(credentials).expect(202);
    await request(app).post("/api/auth/login").send({...credentials,mfaCode:code}).expect(401);

    // Cross-tenant admin cannot deactivate a user in north-campus
    const bob = await db().users.findOne({ email: "bob@north.edu" });
    await adminAgent
      .post(`/api/admin/users/${bob!._id}/deactivate`)
      .set("Content-Type", "application/json")
      .send({})
      .expect(404);

    // Same-tenant user deactivation immediately invalidates existing session cookie
    const charlie = await createUser({
      email: "charlie@campus.test",
      password: "Password123!",
      pin: "1234",
      tenantId: "main",
    });
    const charlieAgent = request.agent(app);
    await charlieAgent
      .post("/api/auth/login")
      .set("Content-Type", "application/json")
      .send({ email: "charlie@campus.test", password: "Password123!" })
      .expect(200);

    await adminAgent
      .post(`/api/admin/users/${charlie._id}/deactivate`)
      .set("Content-Type", "application/json")
      .send({})
      .expect(200);

    await charlieAgent.get("/api/me").expect(401);
  });

  it("handles support tickets and scheduler calibration telemetry", async () => {
    const ticket = await studentAgent
      .post("/api/support/tickets")
      .set("Content-Type", "application/json")
      .send({
        category: "refund",
        subject: "Check refund status",
        description: "Item was out of stock",
        token: "CB-001",
      })
      .expect(201);

    await adminAgent
      .patch(`/api/support/tickets/${ticket.body._id}`)
      .set("Content-Type", "application/json")
      .send({ status: "resolved", resolution: "Refund confirmed" })
      .expect(200);

    expect(ticket.body).not.toHaveProperty("userEmail");
    await db().tickets.updateOne({ _id: ticket.body._id }, { $set: { userEmail: "legacy@campus.test" } });
    const list = await adminAgent.get("/api/support/tickets").expect(200);
    expect(list.body[0]).not.toHaveProperty("userEmail");
    expect((await tenantBUserAgent.get("/api/support/tickets")).body).toEqual([]);

    const shop = await db().shops.findOne({});
    const cal = await adminAgent.get(`/api/shops/${shop!._id}/calibration`).expect(200);
    expect(cal.body.shopId).toBe(shop!._id);
    expect(typeof cal.body.medianAbsErrorMinutes).toBe("number");
  });
});
