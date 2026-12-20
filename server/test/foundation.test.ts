import { afterEach, expect, test, vi } from "vitest";
import type { Router } from "express";
import type { Server } from "socket.io";
import * as database from "../src/db.ts";
import { deployment, bindDatabase } from "../src/environment.ts";
import { challengeTarget, identity } from "../src/identity.ts";
import { redactSensitive } from "../src/infra.ts";
import { sign, type Config } from "../src/auth.ts";
import { gmailCredentials, localMailer, resendConfig } from "../src/email.ts";

const cfg = {
  secret: "test-only-key",
  origin: "https://campus.example",
  domain: "campus.example",
  secure: true,
  simulator: false,
  demo: false,
  relay: { url: "https://relay.example", token: "test-only" },
};
const email = "test@campus.example";
const phone = "+919876543210";
const credentials = {
  email,
  password: "long-password",
  pin: "1234",
  code: "123456",
};
const live = { NODE_ENV: "production", COLLEGE_DOMAIN: cfg.domain };
afterEach(() => {
  vi.restoreAllMocks();
});

test("live defaults reject demo, simulation, staff registration and placeholder domains", () => {
  expect(deployment(live).environment).toBe("live");
  for (const flags of [
    { DEMO_MODE: "true" },
    { SIMULATED_GATEWAY: "true" },
    { ALLOW_ROLE_REGISTRATION: "true" },
    { COLLEGE_DOMAIN: "campus.test" },
    { QLESS_ENV: "development" },
    { QLESS_ENV: "typo" },
    { QLESS_ENV: "live", NODE_ENV: "development" },
    { QLESS_ENV: "staging", SIMULATED_GATEWAY: "true" },
  ])
    expect(() => deployment({ ...live, ...flags })).toThrow();
  expect(
    deployment({ ...live, QLESS_ENV: "demo", DEMO_MODE: "true" }).demo,
  ).toBe(true);
});

test("refuse a mismatched database, unmarked accounts or legacy demo balances", async () => {
  const findOne = vi.fn();
  const ledger = vi.fn();
  const updateOne = vi.fn();
  vi.spyOn(database, "db").mockReturnValue({
    deployment: { findOne, updateOne },
    ledger: { findOne: ledger },
    users: { findOne: async () => ({}) },
  } as unknown as ReturnType<typeof database.db>);
  findOne.mockResolvedValueOnce({ environment: "staging" });
  await expect(bindDatabase("live")).rejects.toThrow("mismatch");
  await expect(bindDatabase("live")).rejects.toThrow("Unmarked");
  ledger.mockResolvedValueOnce({ actor: "simulator" });
  await expect(bindDatabase("live")).rejects.toThrow("Demo data");
  expect(updateOne).not.toHaveBeenCalled();
});

test("restrict enrollment to the exact domain and one matching contact", () => {
  for (const input of [
    { email: "t@sub.campus.example" },
    { email: "t@othercampus.example" },
    { email: "t@campus.example.attacker.test" },
    { phone },
    { phone, email },
    { email, channel: "phone" as const },
    {},
  ])
    expect(() =>
      challengeTarget(cfg, { ...input, purpose: "register" }),
    ).toThrow();
  expect(challengeTarget(cfg, { email, purpose: "register" })._id).toBe(
    "register:" + email,
  );
  expect(challengeTarget(cfg, { phone, purpose: "recover" })._id).toBe(
    "recover:" + phone,
  );
});

// Execute the actual handlers without a TCP listener. Database races are tested in api.test.ts.
function routes(demo = false, overrides: Partial<Config> = {}) {
  type Handler = (
    req: { body: unknown },
    res: { json: (data: unknown) => void },
  ) => Promise<void>;
  const handlers = new Map<string, Handler>();
  const router = {
    post(path: string, _limit: unknown, handler: Handler) {
      handlers.set(path, handler);
    },
  };
  identity(
    router as unknown as Router,
    { ...cfg, demo, ...overrides },
    vi.fn(),
    {} as Server,
  );
  return async (path: string, body: unknown) => {
    const json = vi.fn();
    await handlers.get("/auth/" + path)!({ body }, { json });
    return json.mock.calls[0]?.[0];
  };
}

test("CAPTCHA, missing codes, mixed contacts and public staff creation fail before DB access", async () => {
  const call = routes();
  const db = vi.spyOn(database, "db");
  for (const path of ["register", "recover"]) {
    for (const invalid of [
      { code: undefined },
      { code: "ABC123" },
      { phone },
      { captchaId: "old-id", captchaCode: "ABC123" },
    ])
      await expect(
        call(path, { ...credentials, ...invalid }),
      ).rejects.toThrow();
  }
  for (const role of ["admin", "kitchen", "owner", "counter"]) {
    await expect(
      call("register", { ...credentials, role }),
    ).rejects.toMatchObject({ status: 403 });
  }
  expect(db).not.toHaveBeenCalled();
});

test("a demo previews a code without contacting a provider", async () => {
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("unexpected network"));
  const updateOne = vi.fn();
  vi.spyOn(database, "db").mockReturnValue({
    challenges: { updateOne },
  } as unknown as ReturnType<typeof database.db>);
  const result = await routes(true)("challenge", {
    email,
    purpose: "register",
  });
  expect(result.previewCode).toMatch(/^\d{6}$/);
  expect(updateOne.mock.calls[0][1].$set).toMatchObject({
    hash: sign(cfg, "register:" + email + result.previewCode),
    remaining: 5,
  });
  expect(fetch).not.toHaveBeenCalled();
});

test("incorrect codes use the requested purpose and consume an attempt", async () => {
  const findOneAndDelete = vi.fn();
  const updateOne = vi.fn();
  vi.spyOn(database, "db").mockReturnValue({
    challenges: { findOneAndDelete, updateOne },
  } as unknown as ReturnType<typeof database.db>);
  for (const purpose of ["register", "recover"]) {
    const _id = purpose + ":" + email;
    await expect(
      routes()(purpose, {
        ...credentials,
        ...(purpose === "register" ? { registerNo: "TEST123" } : {}),
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(findOneAndDelete).toHaveBeenLastCalledWith({
      _id,
      hash: sign(cfg, _id + credentials.code),
      remaining: { $gt: 0 },
      expires: { $gt: expect.any(Date) },
    });
    expect(updateOne).toHaveBeenLastCalledWith(
      expect.objectContaining({ _id }),
      { $inc: { remaining: -1 } },
    );
  }
});

test("redact nested OTPs and credentials in structured logs", () => {
  expect(
    redactSensitive({
      meta: { code: "one", previewCode: "two", mfaCode: "three" },
    }),
  ).toEqual({
    meta: {
      code: "[REDACTED]",
      previewCode: "[REDACTED]",
      mfaCode: "[REDACTED]",
    },
  });
});

test("a live relay receives the normalized destination and code, only a receipt reaches the client", async () => {
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(null, { status: 202 }));
  const updateOne = vi.fn().mockResolvedValue({ matchedCount: 1 });
  vi.spyOn(database, "db").mockReturnValue({
    challenges: { updateOne },
  } as unknown as ReturnType<typeof database.db>);
  const response = await routes()("challenge", {
    email: email.toUpperCase(),
    purpose: "register",
  });
  expect(response).toEqual({
    deliveredTo: email,
    channel: "email",
    sent: true,
  });
  expect(fetch.mock.calls[0][0]).toBe(cfg.relay.url);
  const payload = JSON.parse(String(fetch.mock.calls[0][1]?.body));
  expect(payload).toMatchObject({
    email,
    purpose: "register",
    expiresInSeconds: 600,
    code: expect.stringMatching(/^\d{6}$/),
  });
  expect(updateOne.mock.calls[0][1].$set.hash).toBe(
    sign(cfg, "register:" + email + payload.code),
  );
});

test("failed delivery invalidates only its own challenge and never returns a preview", async () => {
  vi.spyOn(globalThis, "fetch").mockRejectedValue(
    new Error("delivery failure"),
  );
  const updateOne = vi.fn();
  vi.spyOn(database, "db").mockReturnValue({
    challenges: { updateOne },
  } as unknown as ReturnType<typeof database.db>);
  await expect(
    routes()("challenge", { email, purpose: "register" }),
  ).rejects.toMatchObject({ status: 503 });
  expect(updateOne).toHaveBeenCalledTimes(1);
  expect(updateOne.mock.calls[0][1].$set.remaining).toBe(0);
});

test("unknown recovery contacts receive a generic response without sending a message", async () => {
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("unexpected network"));
  vi.spyOn(database, "db").mockReturnValue({
    users: { findOne: async () => null },
  } as unknown as ReturnType<typeof database.db>);
  const response = await routes()("challenge", { phone, purpose: "recover" });
  expect(response).toEqual({
    deliveredTo: phone,
    channel: "phone",
    sent: true,
  });
  expect(fetch).not.toHaveBeenCalled();
});

const testMail = {
  RESEND_API_KEY: "re_test_fixture_only",
  RESEND_FROM: "QLess <verify@sender.example>",
};
const local = {
  relay: undefined,
  mailer: { provider: "resend" as const, config: resendConfig(testMail) },
  secure: false,
  simulator: true,
  localEmail: true,
  origin: "http://127.0.0.1:4100",
};

test("Resend requires an explicit sender and key without exposing credentials", () => {
  for (const env of [
    {},
    { ...testMail, RESEND_API_KEY: "" },
    { ...testMail, RESEND_FROM: "" },
    { ...testMail, RESEND_FROM: "QLess <onboarding@resend.dev>" },
    { ...testMail, RESEND_FROM: "invalid" },
  ])
    expect(() => resendConfig(env)).toThrow(/RESEND_/);
  expect(resendConfig(testMail).from).toBe(testMail.RESEND_FROM);
});

test("only local testing loosens email registration and never enables phones or staff", async () => {
  const outsider = {
    email: "me@personal.example",
    purpose: "register" as const,
  };
  expect(challengeTarget({ ...cfg, ...local }, outsider).target).toBe(
    outsider.email,
  );
  expect(() =>
    challengeTarget({ ...cfg, ...local, secure: true }, outsider),
  ).toThrow();
  expect(() =>
    challengeTarget({ ...cfg, ...local }, { phone, purpose: "register" }),
  ).toThrow();
  await expect(
    routes(false, local)("register", { ...credentials, role: "admin" }),
  ).rejects.toMatchObject({ status: 403 });
});

test("Resend registration and recovery activate only accepted codes and return no secrets", async () => {
  const updateOne = vi.fn().mockResolvedValue({ matchedCount: 1 });
  const lookup = vi.fn().mockResolvedValue({ _id: "existing" });
  vi.spyOn(database, "db").mockReturnValue({
    challenges: { updateOne },
    users: { findOne: lookup },
  } as unknown as ReturnType<typeof database.db>);
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => Response.json({ id: "test-receipt" }));
  const call = routes(false, local);
  const target = "student@personal.example";
  for (const purpose of ["register", "recover"]) {
    const receipt = await call("challenge", { purpose, email: target });
    expect(receipt).toEqual({
      deliveredTo: target,
      sent: true,
      channel: "email",
    });
    const [url, options] = fetch.mock.calls.at(-1)!;
    expect(url).toBe("https://api.resend.com/emails");
    expect(options).toMatchObject({
      method: "POST",
      redirect: "error",
      headers: { Authorization: "Bearer " + testMail.RESEND_API_KEY },
    });
    const body = JSON.parse(String(options?.body));
    expect(body.to).toEqual([target]);
    expect(body.from).toBe(testMail.RESEND_FROM);
    const code = body.text.match(/\b\d{6}\b/)?.[0];
    expect(code).toBeTruthy();
    expect(body.html).toContain(code);
    expect(body.subject).not.toContain(code);
    const pending = updateOne.mock.calls.at(-2)![1].$set;
    expect(pending.remaining).toBe(0);
    const _id = purpose + ":" + target;
    expect(pending.hash).toBe(sign(cfg, _id + code));
    expect(updateOne).toHaveBeenLastCalledWith(
      { _id, sent: pending.sent, hash: pending.hash },
      { $set: { remaining: 5 } },
    );
  }
  expect(lookup).toHaveBeenCalledTimes(1);
});

test("Resend errors, empty receipts and network failure cannot activate or preview a code", async () => {
  const fetch = vi.spyOn(globalThis, "fetch");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const updateOne = vi.fn();
  vi.spyOn(database, "db").mockReturnValue({
    challenges: { updateOne },
  } as unknown as ReturnType<typeof database.db>);
  fetch
    .mockResolvedValueOnce(
      Response.json({ message: "rejected" }, { status: 403 }),
    )
    .mockResolvedValueOnce(Response.json({}))
    .mockRejectedValueOnce(new Error("network unavailable"));
  for (let i = 0; i < 3; i++) {
    await expect(
      routes(false, local)("challenge", { email, purpose: "register" }),
    ).rejects.toMatchObject({ status: 503, code: "CAMPUS_EMAIL_UNAVAILABLE" });
  }
  expect(updateOne).toHaveBeenCalledTimes(3);
  for (const call of updateOne.mock.calls)
    expect(call[1].$set.remaining).toBe(0);
});

test("local provider selection rejects missing secrets and unknown providers", async () => {
  await expect(localMailer(testMail)).resolves.toMatchObject({
    provider: "resend",
  });
  await expect(
    localMailer({ ...testMail, LOCAL_EMAIL_PROVIDER: "gmail" }),
  ).rejects.toThrow("GMAIL_USER");
  await expect(
    localMailer({ ...testMail, LOCAL_EMAIL_PROVIDER: "invalid" }),
  ).rejects.toThrow("LOCAL_EMAIL_PROVIDER");
  expect(
    gmailCredentials({
      GMAIL_USER: email,
      GMAIL_APP_PASSWORD: "test test test test",
    }),
  ).toEqual({ user: email, pass: "testtesttesttest" });
});

test("Gmail requires SMTP acceptance and never sends the code to the browser", async () => {
  const updateOne = vi.fn().mockResolvedValue({ matchedCount: 1 });
  vi.spyOn(database, "db").mockReturnValue({
    challenges: { updateOne },
  } as unknown as ReturnType<typeof database.db>);
  const sendMail = vi
    .fn()
    .mockResolvedValueOnce({ accepted: [email] })
    .mockResolvedValueOnce({ accepted: [] });
  const call = routes(false, {
    ...local,
    mailer: {
      provider: "gmail",
      from: "test@sender.example",
      transport: { verify: vi.fn(), sendMail },
    },
  });
  const input = { email, purpose: "register" };
  expect(await call("challenge", input)).toEqual({
    deliveredTo: email,
    channel: "email",
    sent: true,
  });
  expect(sendMail.mock.calls[0][0].text).toMatch(/\b\d{6}\b/);
  expect(sendMail.mock.calls[0][0].subject).not.toMatch(/\d{6}/);
  await expect(call("challenge", input)).rejects.toMatchObject({ status: 503 });
});

test("the Resend test sender requires one inbox and is unavailable in production", async () => {
  const env = {
    ...testMail,
    RESEND_FROM: "onboarding@resend.dev",
    RESEND_TEST_RECIPIENT: email,
  };
  expect(() => resendConfig(env)).toThrow(/verified/);
  await expect(localMailer({ ...env, NODE_ENV: "production" })).rejects.toThrow(
    /verified/,
  );
  await expect(
    localMailer({ ...env, RESEND_TEST_RECIPIENT: "" }),
  ).rejects.toThrow(/RESEND_TEST_RECIPIENT/);
});

test("the test inbox can receive its own OTP but never another user's code", async () => {
  const mailer = await localMailer({
    ...testMail,
    RESEND_FROM: "onboarding@resend.dev",
    RESEND_TEST_RECIPIENT: email.toUpperCase(),
  });
  const call = routes(false, { ...local, mailer });
  const updateOne = vi.fn().mockResolvedValue({ matchedCount: 1 });
  vi.spyOn(database, "db").mockReturnValue({
    challenges: { updateOne },
  } as unknown as ReturnType<typeof database.db>);
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(Response.json({ id: "test" }));
  for (const purpose of ["register", "recover"]) {
    await expect(
      call("challenge", { email: "other@campus.example", purpose }),
    ).rejects.toMatchObject({ code: "RESEND_TEST_RECIPIENT_ONLY" });
  }
  expect(fetch).not.toHaveBeenCalled();
  expect(updateOne).not.toHaveBeenCalled();
  const receipt = await call("challenge", { email, purpose: "register" });
  expect(receipt).toEqual({ deliveredTo: email, sent: true, channel: "email" });
  expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toMatchObject({
    from: "onboarding@resend.dev",
    to: [email],
  });
});
