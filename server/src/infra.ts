import { db } from "./db.ts";

const REDACTED_KEYS = new Set([
  "code",
  "previewcode",
  "currentotp",
  "mfacode",
  "password",
  "passwordhash",
  "pin",
  "pinhash",
  "pickupcode",
  "pickupsecret",
  "secret",
  "mfasecret",
  "mfaencryptionkey",
  "mfakey",
  "pendingmfa",
  "authorization",
  "cookie",
  "token",
  "jwtsecret",
  "otp",
  "qr",
  "email",
  "useremail",
  "recipientemail",
  "owneremail",
  "studentqr",
  "resendapikey",
  "gmailapppassword",
  "mailrelaytoken",
  "smsrelaytoken",
  "xtrackingkey",
  "xforwardedfor",
  "xqlesssignature",
  "xrazorpaysignature",
  "phone",
  "contact",
  "registerno",
  "identifier",
  "deliveredto",
  "target",
  "ip",
  "ipaddress",
  "device",
  "useragent",
  "subject",
  "description",
  "resolution",
  "outcome",
  "body",
  "raw",
  "apikey",
  "trackingkey",
  "setcookie",
  "signature",
  "accesstoken",
  "refreshtoken",
]);

export function redactSensitive(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map(redactSensitive);
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (REDACTED_KEYS.has(k.toLowerCase().replace(/[-_]/g, ""))) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactSensitive(v);
      }
    }
    return out;
  }
  return value;
}

export function formatStructuredLog(
  level: "info" | "warn" | "error",
  event: string,
  meta?: Record<string, unknown>,
): string {
  return JSON.stringify({
    ts: new Date().toISOString(),
    level,
    event,
    ...(meta ? (redactSensitive(meta) as Record<string, unknown>) : {}),
  });
}

export function logEvent(
  level: "info" | "warn" | "error",
  event: string,
  meta?: Record<string, unknown>,
) {
  const line = formatStructuredLog(level, event, meta);
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

/**
 * Distributed MongoDB lease lock so background jobs never run concurrently
 * across multiple server instances.
 */
export async function withDistributedLock<T>(
  lockId: string,
  ownerId: string,
  ttlMs: number,
  fn: () => Promise<T>,
): Promise<{ acquired: boolean; result?: T }> {
  const now = Date.now();
  const locks = db().jobLocks;
  const acquired = await locks.findOneAndUpdate(
    {
      _id: lockId,
      $or: [{ lockedUntil: { $lte: now } }, { owner: ownerId }],
    },
    { $set: { owner: ownerId, lockedUntil: now + ttlMs } },
    { upsert: true, returnDocument: "after" },
  ).catch((err) => {
    // Duplicate key race on first upsert means another instance won the lock
    if (err?.code === 11000) return null;
    throw err;
  });

  if (!acquired || acquired.owner !== ownerId) {
    return { acquired: false };
  }

  try {
    const result = await fn();
    return { acquired: true, result };
  } finally {
    await locks
      .updateOne(
        { _id: lockId, owner: ownerId },
        { $set: { lockedUntil: 0 } },
      )
      .catch(() => {});
  }
}

const stats = {
  requests: 0,
  errors: 0,
  totalLatencyMs: 0,
  maxLatencyMs: 0,
};

export function recordRequestMetric(durationMs: number, statusCode: number) {
  stats.requests += 1;
  if (statusCode >= 500) stats.errors += 1;
  stats.totalLatencyMs += durationMs;
  if (durationMs > stats.maxLatencyMs) stats.maxLatencyMs = durationMs;
}

export function getMetricsSummary() {
  return {
    requests: stats.requests,
    serverErrors: stats.errors,
    avgLatencyMs: stats.requests
      ? Number((stats.totalLatencyMs / stats.requests).toFixed(2))
      : 0,
    maxLatencyMs: Number(stats.maxLatencyMs.toFixed(2)),
    uptimeSeconds: Math.round(process.uptime()),
  };
}
