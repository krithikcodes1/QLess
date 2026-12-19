import { randomInt, randomUUID } from "node:crypto";
import bcrypt from "bcrypt";
import type { Router, RequestHandler } from "express";
import type { Server } from "socket.io";
import { email, login, pin, registerNo, z } from "@qless/shared";
import { cookie, createUser, profile, sign, type Config } from "./auth.ts";
import { db, ensure } from "./db.ts";

const codeField = z.string().regex(/^\d{6}$/);
const accountRole = z.enum(["student", "kitchen", "owner", "counter", "admin"]);
const registerForm = login.extend({
  pin,
  code: codeField,
  registerNo: registerNo.optional(),
  role: accountRole.optional(),
  shopId: z.string().optional(),
  shopName: z.string().trim().min(2).max(80).optional(),
});
const recoverForm = login.extend({ pin, code: codeField });
export function identity(
  api: Router,
  cfg: Config,
  sensitive: RequestHandler,
  io: Server,
) {
  api.post("/auth/challenge", sensitive, async (req, res) => {
    const { email: address, purpose } = z
      .strictObject({ email, purpose: z.enum(["register", "recover"]) })
      .parse(req.body);
    const _id = purpose + ":" + address,
      code = randomInt(1000000).toString().padStart(6, "0");
    const preview = cfg.simulator && (!cfg.secure || !!cfg.demo);
    ensure(preview || cfg.relay, "CAMPUS_EMAIL_UNAVAILABLE", 503);
    const challenges = db().challenges;
    const issued = await challenges.findOneAndUpdate(
      { _id, sent: { $lte: Date.now() - 30000 } },
      {
        $set: {
          sent: Date.now(),
          hash: sign(cfg, _id + code),
          remaining: 5,
          expires: new Date(new Date().getTime() + 600000),
        },
      },
      { returnDocument: "after" },
    );
    if (!issued) {
      try {
        await challenges.insertOne({
          _id,
          sent: Date.now(),
          hash: sign(cfg, _id + code),
          remaining: 5,
          expires: new Date(new Date().getTime() + 600000),
        });
      } catch (e) {
        if ((e as { code?: number }).code === 11000)
          ensure(false, "WAIT_30_SECONDS", 429);
        throw e;
      }
    }
    if (!preview && cfg.relay) {
      const r = await fetch(cfg.relay.url, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        headers: {
          Authorization: "Bearer " + cfg.relay.token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: address,
          purpose,
          code,
          expiresInSeconds: 600,
        }),
      }).catch(() => null);
      ensure(r?.ok, "CAMPUS_EMAIL_UNAVAILABLE", 503);
    }
    res.json(preview ? { previewCode: code } : { sent: true });
  });
  api.post("/auth/register", sensitive, async (req, res) => {
    const { code, role = "student", shopId, shopName, ...data } = registerForm.parse(req.body);
    if (role === "student") {
      ensure(data.registerNo, "REGISTER_NO_REQUIRED", 400);
    }
    if (role !== "student") {
      ensure(cfg.demo || cfg.simulator, "ROLE_REGISTRATION_RESTRICTED", 403);
    }
    const _id = "register:" + data.email;
    const filter = {
      _id,
      remaining: { $gt: 0 },
      expires: { $gt: new Date() },
    };
    const valid = await db().challenges.findOneAndDelete({
      ...filter,
      hash: sign(cfg, _id + code),
    });
    if (!valid) {
      await db().challenges.updateOne(filter, { $inc: { remaining: -1 } });
      ensure(false, "INVALID_OR_EXPIRED_CODE", 403);
    }
    const existing = await db().users.findOne(
      data.registerNo
        ? { $or: [{ email: data.email }, { registerNo: data.registerNo }] }
        : { email: data.email },
    );
    if (existing) {
      ensure(!data.registerNo || existing.registerNo !== data.registerNo, "REGISTER_NO_EXISTS", 409);
      ensure(false, "EMAIL_EXISTS", 409);
    }
    const dbRole =
      role === "admin" ? "admin" : role === "counter" ? "counter" : "student";
    const u = await createUser(data, dbRole);

    if (role === "kitchen") {
      const targetShop = shopId
        ? await db().shops.findOne({ _id: shopId })
        : await db().shops.findOne({});
      if (targetShop) {
        await db().shops.updateOne(
          { _id: targetShop._id },
          { $addToSet: { kitchen: u._id } },
        );
      }
    } else if (role === "owner") {
      const count = await db().shops.countDocuments();
      const codePrefix =
        "S" + String(count + 1).padStart(2, "0");
      await db().shops.insertOne({
        _id: randomUUID(),
        name: shopName || `${data.email.split("@")[0]}'s Kitchen`,
        code: codePrefix,
        ownerId: u._id,
        kitchen: [u._id],
        openMinute: 480,
        closeMinute: 1260,
        staffCount: 4,
        ordersPerSlot: 12,
        averageBasketWeight: 4,
        minThroughput: 10,
        maxThroughput: 120,
        throughput: 48,
        paused: false,
        revision: 0,
        reductions: {},
        boosts: {},
        learningSince: Date.now(),
      });
    }

    res
      .setHeader("Set-Cookie", cookie(cfg, u))
      .status(201)
      .json(profile(u));
  });
  api.post("/auth/recover", sensitive, async (req, res) => {
    const { code, ...data } = recoverForm.parse(req.body);
    const _id = "recover:" + data.email;
    const filter = {
      _id,
      remaining: { $gt: 0 },
      expires: { $gt: new Date() },
    };
    const valid = await db().challenges.findOneAndDelete({
      ...filter,
      hash: sign(cfg, _id + code),
    });
    if (!valid) {
      await db().challenges.updateOne(filter, { $inc: { remaining: -1 } });
      ensure(false, "INVALID_OR_EXPIRED_CODE", 403);
    }
    const user = await db().users.findOneAndUpdate(
      { email: data.email },
      {
        $set: {
          passwordHash: await bcrypt.hash(data.password, 10),
          pinHash: await bcrypt.hash(data.pin, 10),
          attempts: 0,
          lockedUntil: 0,
        },
        $inc: { version: 1 },
      },
    );
    ensure(user, "ACCOUNT_NOT_FOUND", 404);
    io.in("user:" + user._id).disconnectSockets();
    res.setHeader("Set-Cookie", cookie(cfg)).sendStatus(204);
  });
}
