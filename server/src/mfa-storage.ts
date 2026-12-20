import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { db, type User } from "./db.ts";

type Account = Pick<User, "_id" | "tenantId">;
const context = (user: Account) =>
  Buffer.from(
    JSON.stringify(["QLess:TOTP:v1", user.tenantId || "main", user._id]),
  );

export function mfaStorageKey(value: string | undefined, jwtSecret: string) {
  if (
    !value ||
    !/^[0-9a-f]{64}$/i.test(value) ||
    value.toLowerCase() === jwtSecret.trim().toLowerCase() ||
    /^(..)(?:\1){31}$/.test(value.toLowerCase())
  )
    throw Error(
      "Configure a separate random 32-byte MFA_ENCRYPTION_KEY in hex",
    );
  return Buffer.from(value, "hex");
}

export function protectSeed(user: Account, seed: string, key?: Buffer) {
  if (!/^[A-Z2-7]{32}$/.test(seed)) throw Error("Unsupported MFA enrollment");
  if (!key) return seed; // Only local and demo runtimes can omit a key.
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(context(user));
  const data = Buffer.concat([cipher.update(seed, "ascii"), cipher.final()]);
  return (
    "v1." + Buffer.concat([iv, data, cipher.getAuthTag()]).toString("base64url")
  );
}

export function readSeed(user: Account, stored: string, key?: Buffer) {
  if (!key && /^[A-Z2-7]{32}$/.test(stored)) return stored;
  if (!key || !/^v1\.[\w-]{80}$/.test(stored))
    throw Error("MFA storage migration required");
  const bytes = Buffer.from(stored.slice(3), "base64url");
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12), {
    authTagLength: 16,
  });
  decipher.setAAD(context(user));
  decipher.setAuthTag(bytes.subarray(-16));
  return Buffer.concat([
    decipher.update(bytes.subarray(12, -16)),
    decipher.final(),
  ]).toString("ascii");
}

// Check every stored seed before accepting traffic. Never silently replace a lost key.
export async function verifyMfaStorage(key: Buffer) {
  const users = db().users.find(
    {
      $or: [
        { mfaSecret: { $exists: true } },
        { pendingMfa: { $exists: true } },
        { mfaEnabled: true },
      ],
    },
    {
      projection: {
        tenantId: 1,
        mfaEnabled: 1,
        mfaMethod: 1,
        mfaSecret: 1,
        pendingMfa: 1,
      },
    },
  );
  for await (const user of users) {
    if (user.mfaEnabled && (user.mfaMethod !== "totp" || !user.mfaSecret))
      throw Error(
        "Resolve legacy MFA accounts before starting this environment",
      );
    if (user.mfaSecret) readSeed(user, user.mfaSecret, key);
    if (user.pendingMfa) readSeed(user, user.pendingMfa.secret, key);
  }
}
