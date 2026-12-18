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
export async function createUser(
  input: z.infer<typeof login> & { pin: string; registerNo?: string },
  role: User["role"] = "student",
) {
  const user: User = {
    _id: randomUUID(),
    email: input.email,
    ...(input.registerNo ? { registerNo: input.registerNo } : {}),
    passwordHash: await bcrypt.hash(input.password, 10),
    pinHash: await bcrypt.hash(input.pin, 10),
    role,
    attempts: 0,
    lockedUntil: 0,
    balance: 0,
    qr: randomUUID(),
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
  return u && (u.version ?? 0) === payload.v ? u : null;
}
export async function current(req: Request, cfg: Config, role?: User["role"]) {
  const user = await authenticate(req.headers.cookie, cfg);
  ensure(user, "LOGIN_REQUIRED", 401);
  ensure(!role || user.role === role, "FORBIDDEN", 403);
  return user;
}
export function staff(shop: Shop, user: User, ownerOnly = false) {
  ensure(
    user.role === "admin" ||
      shop.ownerId === user._id ||
      (!ownerOnly && shop.kitchen.includes(user._id)),
    "FORBIDDEN",
    403,
  );
}
export function cookie(cfg: Config, user?: User) {
  return serialize(
    "qless",
    user
      ? jwt.sign({ sub: user._id, v: user.version ?? 0 }, cfg.secret, {
          expiresIn: "8h",
        })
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
    email: u.email,
    role: u.role,
    ...(u.registerNo ? { registerNo: u.registerNo } : {}),
  };
}
export async function loginUser(req: Request, res: Response, cfg: Config) {
  const input = login.parse(req.body);
  const user = await db().users.findOne({ email: input.email });
  ensure(
    user && (await bcrypt.compare(input.password, user.passwordHash)),
    "BAD_CREDENTIALS",
    401,
  );
  res.setHeader("Set-Cookie", cookie(cfg, user)).json(profile(user));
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
