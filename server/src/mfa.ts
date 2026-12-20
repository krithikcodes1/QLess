import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { protectSeed, readSeed } from "./mfa-storage.ts";
import { db, ensure, type User } from "./db.ts";

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const period = 30_000;

// 32 independent five-bit symbols give authenticator apps a 160-bit Base32 key.
export function newAuthenticatorKey() {
  return Array.from(randomBytes(32), (byte) => alphabet[byte & 31]).join("");
}

export function generateMfaOtp(
  secret: string,
  step = Math.floor(Date.now() / period),
) {
  if (!/^[A-Z2-7]{32}$/.test(secret)) throw Error("Invalid authenticator key");
  const bytes = Buffer.alloc(20);
  let bits = 0,
    value = 0,
    offset = 0;
  for (const ch of secret) {
    value = (value << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes[offset++] = (value >>> bits) & 255;
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", bytes).update(counter).digest();
  const truncated = digest.readUInt32BE(digest[19] & 15) & 0x7fffffff;
  return String(truncated % 1_000_000).padStart(6, "0");
}

export function matchingStep(secret: string, code: string, now = Date.now()) {
  if (!/^\d{6}$/.test(code)) return null;
  const step = Math.floor(now / period);
  for (const candidate of [step, step - 1, step + 1]) {
    if (
      candidate >= 0 &&
      timingSafeEqual(
        Buffer.from(generateMfaOtp(secret, candidate)),
        Buffer.from(code),
      )
    )
      return candidate;
  }
  return null;
}

export function enrolled(u: User) {
  return !!(u.mfaEnabled && u.mfaMethod === "totp" && u.mfaSecret);
}

export async function beginEnrollment(user: User, key?: Buffer) {
  const secret = newAuthenticatorKey();
  const result = await db().users.updateOne(
    {
      _id: user._id,
      mfaEnabled: { $ne: true },
      active: { $ne: false },
      version: user.version ?? { $exists: false },
    },
    {
      $set: {
        pendingMfa: {
          secret: protectSeed(user, secret, key),
          expires: Date.now() + 600000,
        },
      },
    },
  );
  ensure(result.matchedCount, "MFA_SETUP_UNAVAILABLE");
  return { secret, email: user.email };
}

export async function confirmEnrollment(
  user: User,
  code: string,
  key?: Buffer,
) {
  const pending = user.pendingMfa;
  ensure(
    !user.mfaEnabled && pending && pending.expires > Date.now(),
    "MFA_SETUP_EXPIRED",
    403,
  );
  const step = matchingStep(readSeed(user, pending.secret, key), code);
  ensure(step !== null, "INVALID_MFA_CODE", 403);
  const updated = await db().users.findOneAndUpdate(
    {
      _id: user._id,
      active: { $ne: false },
      mfaEnabled: { $ne: true },
      "pendingMfa.secret": pending.secret,
      "pendingMfa.expires": { $gt: Date.now() },
      version: user.version ?? { $exists: false },
    },
    {
      $set: {
        mfaSecret: pending.secret,
        mfaEnabled: true,
        mfaMethod: "totp",
        mfaLastStep: step,
      },
      $unset: { pendingMfa: "" },
      $inc: { version: 1 },
    },
    { returnDocument: "after" },
  );
  ensure(updated, "MFA_SETUP_EXPIRED", 403);
  await db().sessions.updateMany(
    { userId: user._id },
    { $set: { revoked: true } },
  );
  return updated;
}

export async function consumeAuthenticator(
  user: User,
  code: string,
  key?: Buffer,
) {
  ensure(enrolled(user) && user.mfaSecret, "MFA_REENROLLMENT_REQUIRED", 403);
  const step = matchingStep(readSeed(user, user.mfaSecret, key), code);
  ensure(step !== null, "INVALID_MFA_CODE", 401);
  const result = await db().users.updateOne(
    {
      _id: user._id,
      mfaEnabled: true,
      mfaSecret: user.mfaSecret,
      active: { $ne: false },
      $or: [
        { mfaLastStep: { $exists: false } },
        { mfaLastStep: { $lt: step } },
      ],
    },
    { $set: { mfaLastStep: step } },
  );
  ensure(result.matchedCount, "MFA_CODE_USED", 401);
}
