import { randomUUID, createHmac, timingSafeEqual } from "node:crypto";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import { parse, serialize } from "cookie";
import type { Request, Response } from "express";
import { login, z, type Shop } from "@qless/shared";
import { db, ensure, type User } from "./db.ts";

export type Config = {
  secret: string;
  domain: string;
  origin: string;
  secure: boolean;
  simulator: boolean;
  demo?: boolean;
  relay?: { url: string; token: string };
};
export const sign = (cfg: Config, value: string) =>
  createHmac("sha256", cfg.secret).update(value).digest("base64url");
export function matches(a: string, b: string) {
  return (
    Buffer.byteLength(a) === Buffer.byteLength(b) &&
    timingSafeEqual(Buffer.from(a), Buffer.from(b))
  );
}
export function isAllowedOrigin(origin: string | undefined, cfg: Config): boolean {
  if (!origin || origin === cfg.origin) return true;
  if (!cfg.secure) {
    try {
      const a = new URL(origin);
      const b = new URL(cfg.origin);
      const loopback = (h: string) => h === "localhost" || h === "127.0.0.1";
      if (loopback(a.hostname) && loopback(b.hostname) && a.port === b.port) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}
export function tenantOf(user?: Pick<User, "tenantId"> | null): string {
  return user?.tenantId || "main";
}
export function tenantFilter(tenantId: string) {
  return tenantId === "main"
    ? { $or: [{ tenantId: "main" }, { tenantId: { $exists: false } }] }
    : { tenantId };
}
export async function createUser(
  input: z.infer<typeof login> & {
    pin: string;
    registerNo?: string;
    phone?: string;
    tenantId?: string;
  },
  role: User["role"] = "student",
) {
  const user: User = {
    _id: randomUUID(),
    tenantId: input.tenantId || "main",
    email: input.email,
    ...(input.phone ? { phone: input.phone } : {}),
    ...(input.registerNo ? { registerNo: input.registerNo } : {}),
    passwordHash: await bcrypt.hash(input.password, 10),
    pinHash: await bcrypt.hash(input.pin, 10),
    role,
    attempts: 0,
    lockedUntil: 0,
    balance: 0,
    qr: randomUUID(),
    active: true,
  };
  await db().users.insertOne(user);
  return user;
}
export async function authenticate(header: string | undefined, cfg: Config) {
  const token = parse(header ?? "").qless;
  if (!token) return null;
  let payload;
  try {
    payload = jwt.verify(token, cfg.secret, { algorithms: ["HS256"] });
  } catch {
    return null;
  }
  if (typeof payload === "string" || !payload.sub) return null;
  const u = await db().users.findOne({ _id: payload.sub });
  if (!u || u.active === false || (u.version ?? 0) !== payload.v) return null;
  if (typeof payload.sid === "string") {
    const sess = await db().sessions.findOne({ _id: payload.sid });
    if (sess?.revoked) return null;
    if (sess) {
      await db()
        .sessions.updateOne({ _id: sess._id }, { $set: { lastSeen: Date.now() } })
        .catch(() => {});
    }
  }
  return u;
}
export async function current(req: Request, cfg: Config, role?: User["role"]) {
  const user = await authenticate(req.headers.cookie, cfg);
  ensure(user, "LOGIN_REQUIRED", 401);
  ensure(!role || user.role === role, "FORBIDDEN", 403);
  return user;
}
export function staff(shop: Shop & { tenantId?: string }, user: User, ownerOnly = false) {
  ensure(
    user.role !== "superadmin" &&
      tenantOf(user) === (shop.tenantId || "main") &&
      (user.role === "admin" ||
        shop.ownerId === user._id ||
        (!ownerOnly && shop.kitchen.includes(user._id))),
    "FORBIDDEN",
    403,
  );
}
export function cookie(cfg: Config, user?: User, sessionId?: string) {
  return serialize(
    "qless",
    user
      ? jwt.sign(
          { sub: user._id, v: user.version ?? 0, ...(sessionId ? { sid: sessionId } : {}) },
          cfg.secret,
          { expiresIn: "8h" },
        )
      : "",
    {
      secure: cfg.secure || cfg.origin.startsWith("https://"),
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: user ? 28800 : 0,
    },
  );
}
export function profile(u: User) {
  return {
    id: u._id,
    tenantId: tenantOf(u),
    email: u.email,
    ...(u.phone ? { phone: u.phone } : {}),
    role: u.role,
    mfaEnabled: !!u.mfaEnabled,
    ...(u.registerNo ? { registerNo: u.registerNo } : {}),
  };
}
export async function createSessionRecord(user: User, req: Request): Promise<string> {
  const sid = randomUUID();
  await db().sessions.insertOne({
    _id: sid,
    userId: user._id,
    tenantId: tenantOf(user),
    device: String(req.headers["user-agent"] || "Unknown device").slice(0, 140),
    ip: String(req.ip || req.socket?.remoteAddress || "unknown"),
    createdAt: Date.now(),
    lastSeen: Date.now(),
    revoked: false,
  });
  return sid;
}
export function generateMfaOtp(secret: string, windowStep = Math.floor(Date.now() / 30000)): string {
  const digest = createHmac("sha1", secret).update(String(windowStep)).digest();
  const offset = digest[digest.length - 1] & 0xf;
  const code =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return String(code % 1000000).padStart(6, "0");
}
export function verifyMfaOtp(secret: string, code: string): boolean {
  const step = Math.floor(Date.now() / 30000);
  return [step - 1, step, step + 1].some((w) => matches(generateMfaOtp(secret, w), code));
}
export async function loginUser(req: Request, res: Response, cfg: Config) {
  const rawIdentifier = String(req.body?.email || req.body?.identifier || "").trim();
  const isPhone = /^\+\d{7,15}$/.test(rawIdentifier);
  const password = z.string().min(8).max(72).parse(req.body?.password);
  const user = isPhone
    ? await db().users.findOne({ phone: rawIdentifier })
    : await db().users.findOne({ email: rawIdentifier.toLowerCase() });
  ensure(
    user && user.active !== false && (await bcrypt.compare(password, user.passwordHash)),
    "BAD_CREDENTIALS",
    401,
  );
  if (user.mfaEnabled && user.mfaSecret) {
    const mfaCode = typeof req.body?.mfaCode === "string" ? req.body.mfaCode.trim() : "";
    ensure(mfaCode && verifyMfaOtp(user.mfaSecret, mfaCode), "MFA_REQUIRED", 401);
  }
  const sid = await createSessionRecord(user, req);
  res.setHeader("Set-Cookie", cookie(cfg, user, sid)).json(profile(user));
}
export async function checkPin(u: User, pin: string) {
  ensure(u.lockedUntil <= Date.now(), "PIN_LOCKED", 429);
  if (!(await bcrypt.compare(pin, u.pinHash))) {
    const now = Date.now();
    await db().users.updateOne({ _id: u._id, lockedUntil: { $lte: now } }, [
      { $set: { attempts: { $add: ["$attempts", 1] } } },
      {
        $set: {
          lockedUntil: { $cond: [{ $gte: ["$attempts", 3] }, now + 300000, 0] },
          attempts: { $cond: [{ $gte: ["$attempts", 3] }, 0, "$attempts"] },
        },
      },
    ]);
    ensure(false, "BAD_PIN", 403);
  }
  const result = await db().users.updateOne(
    { _id: u._id, lockedUntil: { $lte: Date.now() } },
    { $set: { attempts: 0, lockedUntil: 0 } },
  );
  ensure(result.matchedCount, "PIN_LOCKED", 429);
}
