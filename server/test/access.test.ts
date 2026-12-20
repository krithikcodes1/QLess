import { afterEach, test, expect, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import bcrypt from "bcrypt";
import type { Shop } from "@qless/shared";
import * as database from "../src/db.ts";
import { authenticate, cookie, loginUser, staff } from "../src/auth.ts";
import {
  generateMfaOtp,
  matchingStep,
  newAuthenticatorKey,
  consumeAuthenticator,
  confirmEnrollment,
} from "../src/mfa.ts";
import {
  decideInvitation,
  invite,
  validateRecipient,
} from "../src/invitations.ts";

const cfg = {
  secret: randomUUID(),
  origin: "http://localhost:4100",
  domain: "campus.test",
  secure: false,
  simulator: true,
};
const admin = {
  _id: "admin",
  tenantId: "main",
  role: "admin",
  email: "admin@campus.test",
} as database.User;
const student = {
  ...admin,
  _id: "member",
  role: "student",
  email: "student@campus.test",
} as database.User;
const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
function mockDb(parts: unknown) {
  vi.spyOn(database, "db").mockReturnValue(
    parts as ReturnType<typeof database.db>,
  );
}
afterEach(() => {
  vi.restoreAllMocks();
});

test("TOTP agrees with the last six digits of all RFC 6238 SHA-1 examples", () => {
  for (const [time, code] of [
    [59, "287082"],
    [1111111109, "081804"],
    [1111111111, "050471"],
    [1234567890, "005924"],
    [2000000000, "279037"],
    [20000000000, "353130"],
  ] as const) {
    expect(generateMfaOtp(secret, Math.floor(time / 30))).toBe(code);
  }
  expect(newAuthenticatorKey()).toMatch(/^[A-Z2-7]{32}$/);
  expect(matchingStep(secret, "287082", 60000)).toBe(1);
  expect(matchingStep(secret, "287082", 90000)).toBeNull();
  expect(matchingStep(secret, "123", 60000)).toBeNull();
});

test("an administrator gets an enrollment challenge, never a session, with password alone", async () => {
  const password = "admin-password";
  const insertOne = vi.fn();
  const json = vi.fn();
  const status = vi.fn().mockReturnValue({ json });
  const setHeader = vi.fn();
  mockDb({
    users: {
      findOne: async () => ({
        ...admin,
        passwordHash: await bcrypt.hash(password, 4),
      }),
      updateOne: async () => ({ matchedCount: 1 }),
    },
    sessions: { insertOne },
  });
  await loginUser(
    { body: { email: admin.email, password } } as Request,
    { json, status, setHeader } as unknown as Response,
    cfg,
  );
  expect(status).toHaveBeenCalledWith(202);
  expect(json.mock.calls[0][0]).toMatchObject({
    mfaRequired: true,
    enrollment: {
      email: admin.email,
      secret: expect.stringMatching(/^[A-Z2-7]{32}$/),
    },
  });
  expect(json.mock.calls[0][0].currentOtp).toBeUndefined();
  expect(setHeader).not.toHaveBeenCalled();
  expect(insertOne).not.toHaveBeenCalled();
});

test("old password-only admin sessions are denied even when the account later enables MFA", async () => {
  const account = {
    ...admin,
    mfaEnabled: true,
    mfaMethod: "totp" as const,
    mfaSecret: secret,
  };
  mockDb({
    users: { findOne: async () => account },
    sessions: {
      findOne: async () => ({ _id: "s", userId: admin._id }),
      updateOne: async () => ({}),
    },
  });
  expect(await authenticate(cookie(cfg, admin, "s"), cfg)).toBeNull();
  expect(await authenticate(cookie(cfg, admin, "s", true), cfg)).toEqual(
    account,
  );
  expect(
    await authenticate(cookie(cfg, admin, undefined, true), cfg),
  ).toBeNull();
});

test("expired setups, replaced setups and authenticator replays are rejected", async () => {
  const updateOne = vi.fn().mockResolvedValue({ matchedCount: 0 });
  mockDb({ users: { updateOne, findOneAndUpdate: async () => null } });
  const code = generateMfaOtp(secret);
  await expect(
    confirmEnrollment({ ...student, pendingMfa: { secret, expires: 0 } }, code),
  ).rejects.toThrow("MFA_SETUP_EXPIRED");
  await expect(
    confirmEnrollment(
      { ...student, pendingMfa: { secret, expires: Date.now() + 300000 } },
      code,
    ),
  ).rejects.toThrow("MFA_SETUP_EXPIRED");
  await expect(
    consumeAuthenticator(
      { ...admin, mfaEnabled: true, mfaMethod: "totp", mfaSecret: secret },
      code,
    ),
  ).rejects.toThrow("MFA_CODE_USED");
  expect(updateOne.mock.calls[0][0].$or[1].mfaLastStep.$lt).toBe(
    updateOne.mock.calls[0][1].$set.mfaLastStep,
  );
});

test("kitchen membership grants only the assigned shop and no owner operations", () => {
  const shop = { ownerId: "owner", kitchen: [student._id] } as Shop;
  expect(() => staff(shop, student)).not.toThrow();
  expect(() => staff(shop, student, true)).toThrow("FORBIDDEN");
  expect(() => staff({ ...shop, kitchen: [] }, student)).toThrow("FORBIDDEN");
  expect(() => staff({ ...shop, tenantId: "other" }, student)).toThrow(
    "FORBIDDEN",
  );
  expect(() => staff({ ...shop, tenantId: "other" }, admin)).toThrow(
    "FORBIDDEN",
  );
});

test("reject absent, cross-campus, inactive, self and privileged invitation targets", () => {
  for (const target of [
    null,
    { ...student, tenantId: "other" },
    { ...student, active: false },
    admin,
    { ...admin, _id: "other" },
  ])
    expect(() => validateRecipient(admin, target)).toThrow();
  expect(validateRecipient(admin, student)).toEqual(student);
});

test("an invitation is scoped, expires in 48 hours and makes no immediate role change", async () => {
  const insertOne = vi.fn();
  const findOne = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({});
  mockDb({
    invitations: { deleteOne: vi.fn(), findOne, insertOne },
    audit: { insertOne: vi.fn() },
  });
  const session = {} as database.Session;
  vi.spyOn(database, "audit").mockResolvedValue(undefined);
  const start = Date.now();
  const result = await invite(admin, student, { role: "admin" }, session);
  expect(result.expires.getTime() - start).toBeGreaterThanOrEqual(48 * 3600000);
  expect(insertOne.mock.calls[0][0]).toMatchObject({
    scope: "campus",
    role: "admin",
    tenantId: "main",
    recipientId: student._id,
    senderId: admin._id,
  });
  await expect(
    invite(admin, student, { role: "counter" }, session),
  ).rejects.toThrow("INVITATION_PENDING");
  await expect(
    invite({ ...student, _id: "other" }, student, { role: "counter" }, session),
  ).rejects.toThrow("FORBIDDEN");
  expect(insertOne).toHaveBeenCalledTimes(1);
});

test("a returning admin must supply a fresh authenticator code to get a session", async () => {
  const password = "admin-password";
  const account = {
    ...admin,
    passwordHash: await bcrypt.hash(password, 4),
    mfaEnabled: true,
    mfaMethod: "totp",
    mfaSecret: secret,
  };
  const insertOne = vi.fn();
  const setHeader = vi.fn();
  const json = vi.fn();
  const status = vi.fn().mockReturnValue({ json });
  const res = { setHeader, json, status } as unknown as Response;
  setHeader.mockReturnValue(res);
  mockDb({
    users: {
      findOne: async () => account,
      updateOne: async () => ({ matchedCount: 1 }),
    },
    sessions: { insertOne },
  });
  const login = (mfaCode?: string) =>
    loginUser(
      {
        body: { email: admin.email, password, mfaCode },
        headers: {},
        socket: {},
      } as unknown as Request,
      res,
      cfg,
    );
  await login();
  expect(json).toHaveBeenCalledWith({ mfaRequired: true });
  await expect(login("wrong")).rejects.toThrow("INVALID_MFA_CODE");
  expect(insertOne).not.toHaveBeenCalled();
  await login(generateMfaOtp(secret));
  expect(insertOne).toHaveBeenCalledTimes(1);
  expect(setHeader).toHaveBeenCalledWith(
    "Set-Cookie",
    expect.stringContaining("qless="),
  );
  expect(JSON.stringify(json.mock.calls)).not.toContain(secret);
});

test("decisions bind to the right participant, campus and expiry before any permission change", async () => {
  const findOneAndDelete = vi.fn().mockResolvedValue(null);
  mockDb({ invitations: { findOneAndDelete } });
  const start = Date.now();
  const session = {} as database.Session;
  for (const action of ["accept", "decline", "cancel"] as const) {
    const user = action === "cancel" ? admin : student;
    await expect(
      decideInvitation(user, "invite", action, session),
    ).rejects.toThrow("INVITATION_UNAVAILABLE");
    const [filter] = findOneAndDelete.mock.calls.at(-1)!;
    expect(filter).toMatchObject({
      _id: "invite",
      tenantId: "main",
      [action === "cancel" ? "senderId" : "recipientId"]: user._id,
    });
    expect(filter.expires.$gt.getTime()).toBeGreaterThanOrEqual(start);
  }
});

test("decline and cancellation record the decision without granting a role", async () => {
  const updateOne = vi.fn();
  const audit = vi.spyOn(database, "audit").mockResolvedValue(undefined);
  mockDb({
    invitations: { findOneAndDelete: async () => ({ role: "admin" }) },
    users: { updateOne },
  });
  for (const action of ["decline", "cancel"] as const) {
    const result = await decideInvitation(
      action === "cancel" ? admin : student,
      "i",
      action,
      {} as database.Session,
    );
    expect(result.signIn).toBe(false);
  }
  expect(updateOne).not.toHaveBeenCalled();
  expect(audit).toHaveBeenCalledTimes(2);
});

test("admin acceptance rechecks the issuer and requires enrolled MFA, then revokes sessions", async () => {
  const findOne = vi
    .fn()
    .mockResolvedValueOnce({ ...admin, role: "student" })
    .mockResolvedValueOnce(student)
    .mockResolvedValueOnce(admin)
    .mockResolvedValueOnce(student)
    .mockResolvedValueOnce(admin)
    .mockResolvedValueOnce({
      ...student,
      mfaEnabled: true,
      mfaSecret: secret,
      mfaMethod: "totp",
    });
  const updateOne = vi.fn(),
    updateMany = vi.fn();
  vi.spyOn(database, "audit").mockResolvedValue(undefined);
  mockDb({
    invitations: {
      findOneAndDelete: async () => ({
        role: "admin",
        senderId: admin._id,
        recipientEmail: student.email,
      }),
      deleteMany: vi.fn(),
    },
    users: { findOne, updateOne },
    sessions: { updateMany },
  });
  const session = {} as database.Session;
  const accept = () => decideInvitation(student, "i", "accept", session);
  await expect(accept()).rejects.toThrow("INVITATION_UNAVAILABLE");
  await expect(accept()).rejects.toThrow("ENABLE_MFA_FIRST");
  expect(updateOne).not.toHaveBeenCalled();
  expect((await accept()).signIn).toBe(true);
  expect(updateOne).toHaveBeenCalledWith(
    { _id: student._id },
    { $set: { role: "admin" }, $inc: { version: 1 } },
    { session },
  );
  expect(updateMany).toHaveBeenCalledWith(
    { userId: student._id },
    { $set: { revoked: true } },
    { session },
  );
});
