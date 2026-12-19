import { randomInt, randomUUID } from "node:crypto";
import bcrypt from "bcrypt";
import nodemailer from "nodemailer";
import type { Router, RequestHandler } from "express";
import type { Server } from "socket.io";
import { email, login, pin, registerNo, z } from "@qless/shared";
import { cookie, createUser, profile, sign, type Config } from "./auth.ts";
import { db, ensure } from "./db.ts";

const codeField = z.string().regex(/^[A-Za-z0-9]{6}$/);
const phoneField = z.string().regex(/^\+\d{7,15}$/, "Use E.164 format like +919876543210");
const accountRole = z.enum(["student", "kitchen", "owner", "counter", "admin"]);

const registerForm = z.strictObject({
  email: email.optional(),
  phone: phoneField.optional(),
  channel: z.enum(["email", "phone"]).optional(),
  password: login.shape.password,
  pin,
  code: codeField.optional(),
  captchaId: z.string().optional(),
  captchaCode: codeField.optional(),
  registerNo: registerNo.optional(),
  role: accountRole.optional(),
  shopId: z.string().optional(),
  shopName: z.string().trim().min(2).max(80).optional(),
});

const recoverForm = z.strictObject({
  email: email.optional(),
  phone: phoneField.optional(),
  channel: z.enum(["email", "phone"]).optional(),
  password: login.shape.password,
  pin,
  code: codeField.optional(),
  captchaId: z.string().optional(),
  captchaCode: codeField.optional(),
});

async function sendSmsOtp(toPhone: string, code: string, purpose: string): Promise<boolean> {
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
  if (smsRelayUrl && smsRelayToken) {
    const r = await fetch(smsRelayUrl, {
      method: "POST",
      signal: AbortSignal.timeout(5000),
      headers: {
        Authorization: `Bearer ${smsRelayToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ phone: toPhone, code, purpose, expiresInSeconds: 600 }),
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
  purpose: string,
  cfg: Config,
): Promise<boolean> {
  const gmailUser = process.env.GMAIL_USER?.trim();
  const gmailPass = process.env.GMAIL_APP_PASSWORD?.trim();
  if (gmailUser && gmailPass) {
    try {
      const transporter = nodemailer.createTransport({
        service: "gmail",
        auth: { user: gmailUser, pass: gmailPass },
      });
      await transporter.sendMail({
        from: `"QLess Campus" <${gmailUser}>`,
        to: toEmail,
        subject: `Your QLess ${purpose} verification code: ${code}`,
        text: `Your QLess ${purpose} verification code is ${code}. It expires in 10 minutes.`,
        html: `<div style="font-family:sans-serif;padding:20px"><h2>QLess Verification</h2><p>Your ${purpose} verification code is:</p><h1 style="letter-spacing:4px;color:#FF3D14">${code}</h1><p>This code expires in 10 minutes.</p></div>`,
      });
      return true;
    } catch {
      return false;
    }
  }

  const resendKey = process.env.RESEND_API_KEY?.trim();
  if (resendKey) {
    const from = process.env.RESEND_FROM?.trim() || "QLess <onboarding@resend.dev>";
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      signal: AbortSignal.timeout(5000),
      headers: {
        Authorization: `Bearer ${resendKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [toEmail],
        subject: `Your QLess ${purpose} verification code: ${code}`,
        text: `Your QLess ${purpose} verification code is ${code}. It expires in 10 minutes.`,
      }),
    }).catch(() => null);
    return !!r?.ok;
  }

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

  return false;
}

export function identity(
  api: Router,
  cfg: Config,
  sensitive: RequestHandler,
  io: Server,
) {
  api.get("/auth/captcha", sensitive, async (_req, res) => {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let text = "";
    for (let i = 0; i < 6; i++) {
      text += alphabet[randomInt(alphabet.length)];
    }
    const captchaId = randomUUID();
    const _id = `captcha:${captchaId}`;
    await db().challenges.insertOne({
      _id,
      sent: Date.now(),
      hash: sign(cfg, _id + text),
      remaining: 5,
      expires: new Date(Date.now() + 600000),
    });

    const chars = text
      .split("")
      .map((ch, idx) => {
        const x = 22 + idx * 30;
        const y = 34 + (idx % 2 === 0 ? -3 : 4);
        const rot = (idx % 2 === 0 ? -1 : 1) * (5 + (idx % 3) * 4);
        const color = idx % 3 === 0 ? "#FF3D14" : "#111111";
        return `<text x="${x}" y="${y}" fill="${color}" font-family="monospace" font-size="26" font-weight="800" transform="rotate(${rot} ${x} ${y})">${ch}</text>`;
      })
      .join("");

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="210" height="54" viewBox="0 0 210 54"><rect width="210" height="54" rx="10" fill="#EFE9DD"/><line x1="8" y1="18" x2="202" y2="38" stroke="#D9D1C1" stroke-width="2"/><line x1="12" y1="40" x2="196" y2="14" stroke="#D9D1C1" stroke-width="2"/>${chars}</svg>`;
    res.json({ captchaId, svg });
  });

  api.post("/auth/challenge", sensitive, async (req, res) => {
    const parsed = z
      .strictObject({
        email: email.optional(),
        phone: phoneField.optional(),
        channel: z.enum(["email", "phone"]).optional(),
        purpose: z.enum(["register", "recover"]),
      })
      .parse(req.body);

    const channel = parsed.channel || (parsed.phone ? "phone" : "email");
    const target = channel === "phone" ? parsed.phone : parsed.email;
    ensure(target, channel === "phone" ? "PHONE_REQUIRED" : "EMAIL_REQUIRED", 400);

    const _id = `${parsed.purpose}:${target}`;
    const code = randomInt(1000000).toString().padStart(6, "0");
    const preview = cfg.simulator && (!cfg.secure || !!cfg.demo);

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

    let deliveredLive = false;
    if (channel === "phone") {
      deliveredLive = await sendSmsOtp(target, code, parsed.purpose);
      if (!preview) ensure(deliveredLive, "SMS_DELIVERY_UNAVAILABLE", 503);
    } else {
      deliveredLive = await sendEmailOtp(target, code, parsed.purpose, cfg);
      if (!preview) ensure(deliveredLive, "CAMPUS_EMAIL_UNAVAILABLE", 503);
    }

    res.json({
      deliveredTo: target,
      channel,
      sent: true,
      ...(preview && !deliveredLive ? { previewCode: code, simulated: true } : {}),
    });
  });

  api.post("/auth/register", sensitive, async (req, res) => {
    const { code, captchaId, captchaCode, role = "student", shopId, shopName, channel, ...data } =
      registerForm.parse(req.body);
    if (role === "student") {
      ensure(data.registerNo, "REGISTER_NO_REQUIRED", 400);
    }
    if (role !== "student") {
      ensure(
        cfg.demo || cfg.simulator || process.env.ALLOW_ROLE_REGISTRATION === "true",
        "ROLE_REGISTRATION_RESTRICTED",
        403,
      );
    }

    const usePhone = channel === "phone" || (!data.email && !!data.phone);
    const target = usePhone ? data.phone : data.email;
    ensure(target, "EMAIL_OR_PHONE_REQUIRED", 400);

    const _id = captchaId ? `captcha:${captchaId}` : `register:${target}`;
    const suppliedCode = (captchaId ? captchaCode : code)?.toUpperCase() || "";
    ensure(suppliedCode.length === 6, "INVALID_OR_EXPIRED_CODE", 403);
    const filter = {
      _id,
      remaining: { $gt: 0 },
      expires: { $gt: new Date() },
    };
    const valid = await db().challenges.findOneAndDelete({
      ...filter,
      hash: sign(cfg, _id + suppliedCode),
    });
    if (!valid) {
      await db().challenges.updateOne(filter, { $inc: { remaining: -1 } });
      ensure(false, captchaId ? "INVALID_CAPTCHA" : "INVALID_OR_EXPIRED_CODE", 403);
    }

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
      .setHeader("Set-Cookie", cookie(cfg, u))
      .status(201)
      .json(profile(u));
  });

  api.post("/auth/recover", sensitive, async (req, res) => {
    const { code, captchaId, captchaCode, channel, ...data } = recoverForm.parse(req.body);
    const usePhone = channel === "phone" || (!data.email && !!data.phone);
    const target = usePhone ? data.phone : data.email;
    ensure(target, "EMAIL_OR_PHONE_REQUIRED", 400);

    const _id = captchaId ? `captcha:${captchaId}` : `recover:${target}`;
    const suppliedCode = (captchaId ? captchaCode : code)?.toUpperCase() || "";
    ensure(suppliedCode.length === 6, "INVALID_OR_EXPIRED_CODE", 403);
    const filter = {
      _id,
      remaining: { $gt: 0 },
      expires: { $gt: new Date() },
    };
    const valid = await db().challenges.findOneAndDelete({
      ...filter,
      hash: sign(cfg, _id + suppliedCode),
    });
    if (!valid) {
      await db().challenges.updateOne(filter, { $inc: { remaining: -1 } });
      ensure(false, captchaId ? "INVALID_CAPTCHA" : "INVALID_OR_EXPIRED_CODE", 403);
    }

    const user = await db().users.findOneAndUpdate(
      usePhone ? { phone: target } : { email: target },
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
