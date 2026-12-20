import { randomInt, randomUUID } from "node:crypto";
import bcrypt from "bcrypt";
import type { Router, RequestHandler } from "express";
import type { Server } from "socket.io";
import { email, login, pin, registerNo, z } from "@qless/shared";
import {
  cookie,
  createSessionRecord,
  createUser,
  profile,
  sign,
  type Config,
} from "./auth.ts";
import { sendEmailCode } from "./email.ts";
import { db, ensure } from "./db.ts";

const contactFields = {
  email: email.optional(),
  phone: z
    .string()
    .regex(/^\+\d{7,15}$/)
    .optional(),
  channel: z.enum(["email", "phone"]).optional(),
};
const challengeForm = z.strictObject({
  ...contactFields,
  purpose: z.enum(["register", "recover"]),
});
const recoverForm = z.strictObject({
  ...contactFields,
  password: login.shape.password,
  pin,
  code: z.string().regex(/^\d{6}$/),
});
const registerForm = recoverForm.extend({
  registerNo: registerNo.optional(),
  role: z.enum(["student", "kitchen", "owner", "counter", "admin"]).optional(),
  shopId: z.string().optional(),
  shopName: z.string().trim().min(2).max(80).optional(),
});

// Never attach a second, unverified contact to an account.
export function challengeTarget(
  cfg: Config,
  input: z.infer<typeof challengeForm>,
) {
  const { email, phone, purpose } = input;
  ensure(!!email !== !!phone, "ONE_CONTACT_REQUIRED", 400);
  const channel = phone ? "phone" : "email";
  ensure(!input.channel || input.channel === channel, "CHANNEL_MISMATCH", 400);
  if (cfg.staging)
    ensure(email?.endsWith("@" + cfg.domain.toLowerCase()), "COLLEGE_EMAIL_REQUIRED", 403);
  if (cfg.localEmail && !cfg.secure) {
    ensure(email, "EMAIL_REQUIRED", 400);
    if (cfg.mailer?.provider === "resend" && cfg.mailer.config.testRecipient)
      ensure(
        email === cfg.mailer.config.testRecipient,
        "RESEND_TEST_RECIPIENT_ONLY",
        403,
      );
  } else if (purpose === "register" && !cfg.demo) {
    ensure(
      email?.endsWith("@" + cfg.domain.toLowerCase()),
      "COLLEGE_EMAIL_REQUIRED",
      403,
    );
  }
  const target = (phone ?? email)!;
  return { channel, target, _id: purpose + ":" + target } as const;
}

// Phone accounts use a synthetic email. It must never serve as a reset address.
function recoveryAccount(channel: "phone" | "email", target: string) {
  return channel === "phone"
    ? { phone: target }
    : { email: target, phone: { $exists: false } };
}

async function consumeCode(cfg: Config, _id: string, code: string) {
  const challenges = db().challenges;
  const filter = { _id, remaining: { $gt: 0 }, expires: { $gt: new Date() } };
  const valid = await challenges.findOneAndDelete({
    ...filter,
    hash: sign(cfg, _id + code),
  });
  if (!valid) {
    await challenges.updateOne(filter, { $inc: { remaining: -1 } });
    ensure(false, "INVALID_OR_EXPIRED_CODE", 403);
  }
}

async function sendSmsOtp(
  toPhone: string,
  code: string,
  purpose: string,
): Promise<boolean> {
  const sid = process.env.TWILIO_ACCOUNT_SID?.trim();
  const token = process.env.TWILIO_AUTH_TOKEN?.trim();
  const from = process.env.TWILIO_FROM?.trim();
  if (sid && token && from) {
    const auth = Buffer.from(`${sid}:${token}`).toString("base64");
    const body = new URLSearchParams({
      To: toPhone,
      From: from,
      Body: `Your QLess ${purpose} verification code is ${code}. Expires in 10 minutes.`,
    });
    const r = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`,
      {
        method: "POST",
        signal: AbortSignal.timeout(5000),
        headers: {
          Authorization: `Basic ${auth}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body,
      },
    ).catch(() => null);
    return !!r?.ok;
  }

  const smsRelayUrl = process.env.SMS_RELAY_URL?.trim();
  const smsRelayToken = process.env.SMS_RELAY_TOKEN?.trim();
  if (smsRelayUrl?.startsWith("https://") && smsRelayToken) {
    const r = await fetch(smsRelayUrl, {
      redirect: "error",
      method: "POST",
      signal: AbortSignal.timeout(5000),
      headers: {
        Authorization: `Bearer ${smsRelayToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        phone: toPhone,
        code,
        purpose,
        expiresInSeconds: 600,
      }),
    }).catch(() => null);
    return !!r?.ok;
  }

  const fast2smsKey = process.env.FAST2SMS_API_KEY?.trim();
  if (fast2smsKey && toPhone.startsWith("+91")) {
    const local10 = toPhone.slice(3);
    const route = process.env.FAST2SMS_ROUTE?.trim() || "otp";
    const payload =
      route === "q"
        ? {
            route: "q",
            message: `Your QLess ${purpose} verification code is ${code}. Valid for 10 minutes.`,
            numbers: local10,
          }
        : {
            route: "otp",
            variables_values: code,
            numbers: local10,
          };
    const r = await fetch("https://www.fast2sms.com/dev/bulkV2", {
      method: "POST",
      signal: AbortSignal.timeout(5000),
      headers: {
        authorization: fast2smsKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    }).catch(() => null);
    return !!r?.ok;
  }

  return false;
}

async function sendEmailOtp(
  toEmail: string,
  code: string,
  purpose: "register" | "recover",
  cfg: Config,
): Promise<boolean> {
  if (cfg.relay) {
    const r = await fetch(cfg.relay.url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: {
        Authorization: "Bearer " + cfg.relay.token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: toEmail,
        purpose,
        code,
        expiresInSeconds: 600,
      }),
    }).catch(() => null);
    return !!r?.ok;
  }

  return cfg.mailer ? sendEmailCode(cfg.mailer, toEmail, code, purpose) : false;
}

export function identity(
  api: Router,
  cfg: Config,
  sensitive: RequestHandler,
  io: Server,
) {
  api.post("/auth/challenge", sensitive, async (req, res) => {
    const parsed = challengeForm.parse(req.body);
    const { channel, target, _id } = challengeTarget(cfg, parsed);
    const response = { deliveredTo: target, channel, sent: true };
    if (
      !cfg.demo &&
      parsed.purpose === "recover" &&
      !(await db().users.findOne(recoveryAccount(channel, target), {
        projection: { _id: 1 },
      }))
    ) {
      res.json(response);
      return;
    }
    const code = randomInt(1000000).toString().padStart(6, "0");
    const challenges = db().challenges;
    const challenge = {
      sent: Date.now(),
      hash: sign(cfg, _id + code),
      remaining: cfg.demo ? 5 : 0,
      expires: new Date(new Date().getTime() + 600000),
    };
    // A recent challenge cannot match the filter. Its unique _id prevents a second insert.
    try {
      await challenges.updateOne(
        { _id, sent: { $lte: challenge.sent - 30000 } },
        { $set: challenge },
        { upsert: true },
      );
    } catch (e) {
      if ((e as { code?: number }).code === 11000)
        ensure(false, "WAIT_30_SECONDS", 429);
      throw e;
    }

    if (cfg.demo) {
      res.json({ ...response, previewCode: code, simulated: true });
      return;
    }
    const delivered =
      channel === "phone"
        ? await sendSmsOtp(target, code, parsed.purpose)
        : await sendEmailOtp(target, code, parsed.purpose, cfg);
    if (!delivered) {
      ensure(
        false,
        channel === "phone"
          ? "SMS_DELIVERY_UNAVAILABLE"
          : "CAMPUS_EMAIL_UNAVAILABLE",
        503,
      );
    }
    // Only an accepted delivery can activate the code. Ignore late replies for replaced codes.
    const activated = await challenges.updateOne(
      { _id, hash: challenge.hash, sent: challenge.sent },
      { $set: { remaining: 5 } },
    );
    ensure(activated.matchedCount === 1, "INVALID_OR_EXPIRED_CODE", 409);
    res.json(response);
  });

  api.post("/auth/register", sensitive, async (req, res) => {
    const {
      code,
      role = "student",
      shopId,
      shopName,
      ...data
    } = registerForm.parse(req.body);
    ensure(role === "student" || cfg.demo, "ROLE_REGISTRATION_RESTRICTED", 403);
    if (role === "student")
      ensure(data.registerNo, "REGISTER_NO_REQUIRED", 400);
    const { _id } = challengeTarget(cfg, { ...data, purpose: "register" });
    await consumeCode(cfg, _id, code);

    const resolvedEmail =
      data.email || `${data.phone!.replace("+", "")}@mobile.${cfg.domain}`;

    const checks: Record<string, unknown>[] = [{ email: resolvedEmail }];
    if (data.phone) checks.push({ phone: data.phone });
    if (data.registerNo) checks.push({ registerNo: data.registerNo });

    const existing = await db().users.findOne({ $or: checks });
    if (existing) {
      ensure(!data.phone || existing.phone !== data.phone, "PHONE_EXISTS", 409);
      ensure(
        !data.registerNo || existing.registerNo !== data.registerNo,
        "REGISTER_NO_EXISTS",
        409,
      );
      ensure(false, "EMAIL_EXISTS", 409);
    }

    const dbRole =
      role === "admin" ? "admin" : role === "counter" ? "counter" : "student";
    const u = await createUser(
      {
        email: resolvedEmail,
        password: data.password,
        pin: data.pin,
        ...(data.phone ? { phone: data.phone } : {}),
        ...(data.registerNo ? { registerNo: data.registerNo } : {}),
      },
      dbRole,
    );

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
      const codePrefix = "S" + String(count + 1).padStart(2, "0");
      await db().shops.insertOne({
        _id: randomUUID(),
        name: shopName || `${resolvedEmail.split("@")[0]}'s Kitchen`,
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
      .setHeader(
        "Set-Cookie",
        cookie(cfg, u, await createSessionRecord(u, req)),
      )
      .status(201)
      .json(profile(u));
  });

  api.post("/auth/recover", sensitive, async (req, res) => {
    const { code, ...data } = recoverForm.parse(req.body);
    const { _id, target, channel } = challengeTarget(cfg, {
      ...data,
      purpose: "recover",
    });
    await consumeCode(cfg, _id, code);

    const user = await db().users.findOneAndUpdate(
      recoveryAccount(channel, target),
      {
        $set: {
          passwordHash: await bcrypt.hash(data.password, 10),
          pinHash: await bcrypt.hash(data.pin, 10),
          attempts: 0,
          lockedUntil: 0,
        },
        $unset: { pendingMfa: "" },
        $inc: { version: 1 },
      },
    );
    ensure(user, "ACCOUNT_NOT_FOUND", 404);
    await db().sessions.updateMany(
      { userId: user._id },
      { $set: { revoked: true } },
    );
    io.in("user:" + user._id).disconnectSockets();
    res.setHeader("Set-Cookie", cookie(cfg)).sendStatus(204);
  });
}
