import { randomInt } from "node:crypto";
import bcrypt from "bcrypt";
import type { Router, RequestHandler } from "express";
import type { Server } from "socket.io";
import { email, register, z } from "@qless/shared";
import { cookie, createUser, profile, sign, type Config } from "./auth.ts";
import { db, ensure } from "./db.ts";

const form = register.extend({ code: z.string().regex(/^\d{6}$/) });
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
    ensure(address.endsWith("@" + cfg.domain), "COLLEGE_EMAIL_REQUIRED", 400);
    const _id = purpose + ":" + address,
      code = randomInt(1000000).toString().padStart(6, "0");
    const preview = cfg.simulator && !cfg.secure;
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
  for (const purpose of ["register", "recover"] as const) {
    api.post("/auth/" + purpose, sensitive, async (req, res) => {
      const { code, ...data } = form.parse(req.body);
      const _id = purpose + ":" + data.email;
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
      if (purpose === "register") {
        const u = await createUser(data);
        res
          .setHeader("Set-Cookie", cookie(cfg, u))
          .status(201)
          .json(profile(u));
        return;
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
}
