import "dotenv/config";
import { pathToFileURL } from "node:url";
import mongoose from "mongoose";
import { audit, db, transaction } from "./db.ts";
import { deployment, type Environment } from "./environment.ts";
import {
  mfaStorageKey,
  protectSeed,
  readSeed,
  verifyMfaStorage,
} from "./mfa-storage.ts";

// Offline conversion only. No provisioning, account resets or creation of environment markers.
export async function migrateMfa(
  environment: Environment,
  key: Buffer,
  apply = false,
) {
  const d = db();
  if (
    (environment !== "live" && environment !== "staging") ||
    !(await d.deployment.findOne({ _id: "environment", environment }))
  )
    throw Error("A matching existing hosted database marker is required");
  const rows = d.users.find(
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
        mfaSecret: 1,
        mfaMethod: 1,
        pendingMfa: 1,
      },
    },
  );
  const changes = [];
  for await (const u of rows) {
    if (u.mfaEnabled && (!u.mfaSecret || u.mfaMethod !== "totp"))
      throw Error("Legacy MFA requires identity review and re-enrollment");
    const seed = u.mfaSecret;
    if (seed?.startsWith("v1.")) readSeed(u, seed, key);
    const convert = seed !== undefined && !seed.startsWith("v1.");
    if (convert && (!u.mfaEnabled || !/^[A-Z2-7]{32}$/.test(seed)))
      throw Error("Unexpected MFA record requires operator review");
    if (convert || u.pendingMfa)
      changes.push({
        id: u._id,
        original: seed,
        pending: u.pendingMfa,
        encrypted: convert ? protectSeed(u, seed, key) : undefined,
      });
  }
  if (apply) {
    for (const change of changes) {
      await transaction(async (session) => {
        const result = await d.users.updateOne(
          {
            _id: change.id,
            mfaSecret: change.original ?? { $exists: false },
            pendingMfa: change.pending ?? { $exists: false },
          },
          {
            ...(change.encrypted
              ? { $set: { mfaSecret: change.encrypted } }
              : {}),
            $unset: { pendingMfa: "" },
            $inc: { version: 1 },
          },
          { session },
        );
        if (!result.matchedCount)
          throw Error("MFA state changed. Stop writers and repeat preflight.");
        await d.sessions.updateMany(
          { userId: change.id },
          { $set: { revoked: true } },
          { session },
        );
        await audit(
          "campus",
          "system",
          "MFA_STORAGE_MIGRATION",
          { targetId: change.id },
          session,
        );
      });
    }
    await verifyMfaStorage(key);
  }
  return { apply, accounts: changes.length };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { environment } = deployment(process.env);
  const { MONGODB_URI, JWT_SECRET, MFA_ENCRYPTION_KEY } = process.env;
  if (!MONGODB_URI || !JWT_SECRET || !process.env.QLESS_ENV)
    throw Error("Set QLESS_ENV, MONGODB_URI and JWT_SECRET before migration");
  const key = mfaStorageKey(MFA_ENCRYPTION_KEY, JWT_SECRET);
  try {
    await mongoose.connect(MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
    console.log(
      await migrateMfa(environment, key, process.argv[2] === "--apply"),
    );
  } catch {
    console.error(
      "MFA migration stopped. Check database ownership, key, legacy enrollments and offline status.",
    );
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}
