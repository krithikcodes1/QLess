import {
  beginEnrollment,
  confirmEnrollment,
  consumeAuthenticator,
  enrolled,
} from "./mfa.ts";
import type { Mailer } from "./email.ts";
import { randomUUID, createHmac, timingSafeEqual } from "node:crypto";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import { parse, serialize } from "cookie";
import type { Request, Response } from "express";
import { login, z, type Shop } from "@qless/shared";
import { db, ensure, type User } from "./db.ts";

export type Config = {
  secret: string;
  mfaKey?: Buffer;
  staging?: boolean;
  domain: string;
  origin: string;
  secure: boolean;
  simulator: boolean;
  demo?: boolean;
  localEmail?: boolean;
  mailer?: Mailer;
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
export function isAllowedOrigin(
  origin: string | undefined,
  cfg: Config,
): boolean {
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
  if (
    !cfg.demo &&
    (u.mfaEnabled || u.role === "admin" || u.role === "superadmin") &&
    (!enrolled(u) || payload.mfa !== true)
  )
    return null;
  if (!cfg.demo && typeof payload.sid !== "string") return null;
  if (typeof payload.sid === "string") {
    const sess = await db().sessions.findOne({ _id: payload.sid });
    if (!sess || sess.revoked || sess.userId !== u._id) return null;
    await db()
      .sessions.updateOne({ _id: sess._id }, { $set: { lastSeen: Date.now() } })
      .catch(() => {});
  }
  return u;
}
export async function current(req: Request, cfg: Config, role?: User["role"]) {
  const user = await authenticate(req.headers.cookie, cfg);
  ensure(user, "LOGIN_REQUIRED", 401);
  ensure(!role || user.role === role, "FORBIDDEN", 403);
  return user;
}
export function staff(shop: Shop, user: User, ownerOnly = false) {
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
export const SESSION_SECONDS = 8 * 60 * 60;
export function cookie(
  cfg: Config,
  user?: User,
  sessionId?: string,
  mfa = false,
) {
  return serialize(
    "qless",
    user
      ? jwt.sign(
          {
            sub: user._id,
            mfa,
            v: user.version ?? 0,
            ...(sessionId ? { sid: sessionId } : {}),
          },
          cfg.secret,
          { expiresIn: SESSION_SECONDS },
        )
      : "",
    {
      secure: cfg.secure || cfg.origin.startsWith("https://"),
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: user ? SESSION_SECONDS : 0,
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
export async function createSessionRecord(
  user: User,
  req: Request,
): Promise<string> {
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
export async function loginUser(req: Request, res: Response, cfg: Config) {
  const rawIdentifier = String(
    req.body?.email || req.body?.identifier || "",
  ).trim();
  const isPhone = /^\+\d{7,15}$/.test(rawIdentifier);
  const password = login.shape.password.parse(req.body?.password);
  let user = isPhone
    ? await db().users.findOne({ phone: rawIdentifier })
    : await db().users.findOne({ email: rawIdentifier.toLowerCase() });
  ensure(
    user &&
      user.active !== false &&
      (await bcrypt.compare(password, user.passwordHash)),
    "BAD_CREDENTIALS",
    401,
  );
  const code =
    typeof req.body?.mfaCode === "string" ? req.body.mfaCode.trim() : "";
  const required =
    !cfg.demo && (user.role === "admin" || user.role === "superadmin");
  let verified = false;
  if (user.mfaEnabled) {
    ensure(enrolled(user), "MFA_REENROLLMENT_REQUIRED", 403);
    if (!code) {
      res.status(202).json({ mfaRequired: true });
      return;
    }
    await consumeAuthenticator(user, code, cfg.mfaKey);
    verified = true;
  } else if (required) {
    if (!code) {
      res
        .status(202)
        .json({ mfaRequired: true, enrollment: await beginEnrollment(user, cfg.mfaKey) });
      return;
    }
    user = await confirmEnrollment(user, code, cfg.mfaKey);
    verified = true;
  }
  const sid = await createSessionRecord(user, req);
  res
    .setHeader("Set-Cookie", cookie(cfg, user, sid, verified))
    .json(profile(user));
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
