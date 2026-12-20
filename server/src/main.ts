import "dotenv/config";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import mongoose from "mongoose";
import { createApp } from "./app.ts";
import { connect, db } from "./db.ts";
import { localMailer, resendConfig, type Mailer } from "./email.ts";
import { mfaStorageKey, verifyMfaStorage } from "./mfa-storage.ts";
import { expirePrivateData } from "./privacy.ts";
import { seed } from "./seed.ts";
import { logEvent, withDistributedLock } from "./infra.ts";
import {
  bindDatabase,
  deployment,
  verifyStagingAccounts,
  type Environment,
} from "./environment.ts";
import type { Config } from "./auth.ts";
export async function start(
  uri: string,
  cfg: Config,
  environment: Environment,
  cleanup?: () => Promise<void>,
) {
  if (
    cfg.localEmail &&
    (environment !== "development" ||
      cfg.demo ||
      cfg.secure ||
      process.env.HOST !== "127.0.0.1" ||
      !cfg.mailer)
  )
    throw Error("Open email enrollment is restricted to local inbox testing");
  const hosted = environment === "staging" || environment === "live";
  if (Boolean(cfg.demo) !== (environment === "demo"))
    throw Error("Demo and database environment must match");
  if (
    hosted &&
    (!cfg.secure ||
      cfg.simulator ||
      !cfg.mfaKey ||
      cfg.mfaKey.length !== 32 ||
      !URL.canParse(cfg.origin) ||
      new URL(cfg.origin).protocol !== "https:" ||
      new URL(cfg.origin).origin !== cfg.origin)
  )
    throw Error(
      "Hosted accounts require an HTTPS origin, MFA key and disabled simulation",
    );
  await connect(uri, async () => {
    await bindDatabase(environment);
    if (environment === "staging") await verifyStagingAccounts(cfg.domain);
    if (cfg.mfaKey) await verifyMfaStorage(cfg.mfaKey);
  });
  if (
    cfg.demo &&
    !(await db().users.countDocuments()) &&
    !(await db().shops.countDocuments())
  ) {
    await seed(cfg.domain);
  }
  const { server, tick, io } = createApp({
    ...cfg,
    staging: environment === "staging",
  });
  const port = Number(process.env.PORT || 4000);
  const host = process.env.HOST || (cfg.secure ? "0.0.0.0" : "127.0.0.1");
  const instanceId = randomUUID();
  let running = false;
  let nextCleanup = 0;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await withDistributedLock("qless:tick", instanceId, 14000, tick);
      if (Date.now() >= nextCleanup) {
        await withDistributedLock(
          "qless:privacy",
          instanceId,
          60000,
          expirePrivateData,
        );
        nextCleanup = Date.now() + 3600000;
      }
    } catch (e) {
      logEvent("error", "background_tick_failed", {
        error: e instanceof Error ? e.name : "unknown",
      });
    } finally {
      running = false;
    }
  }, 15000);
  server.listen(port, host, () =>
    logEvent("info", "qless_api_listening", { host, port }),
  );
  async function stop() {
    clearInterval(timer);
    await io.close();
    await mongoose.disconnect();
    await cleanup?.();
  }
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const {
    MONGODB_URI,
    JWT_SECRET,
    CLIENT_ORIGIN,
    RENDER_EXTERNAL_URL,
    COLLEGE_DOMAIN,
  } = process.env;
  const origin = (CLIENT_ORIGIN || RENDER_EXTERNAL_URL || "").replace(
    /\/$/,
    "",
  );
  const { secure, demo, simulator, environment } = deployment(process.env);
  if (
    !MONGODB_URI ||
    !JWT_SECRET ||
    JWT_SECRET.trim().length < 32 ||
    !origin ||
    !COLLEGE_DOMAIN
  )
    throw Error("Configure .env using .env.example");
  const { MAIL_RELAY_URL, MAIL_RELAY_TOKEN } = process.env;
  const relay =
    MAIL_RELAY_URL && MAIL_RELAY_TOKEN
      ? { url: MAIL_RELAY_URL, token: MAIL_RELAY_TOKEN }
      : undefined;
  if (relay && new URL(relay.url).protocol !== "https:")
    throw Error("Email relay requires HTTPS");
  let mailer: Mailer | undefined;
  if (!demo && !relay) {
    if (
      !secure &&
      (process.env.LOCAL_EMAIL_PROVIDER === "gmail" ||
        (!process.env.LOCAL_EMAIL_PROVIDER &&
          !process.env.RESEND_API_KEY &&
          process.env.GMAIL_USER))
    ) {
      mailer = await localMailer({
        ...process.env,
        LOCAL_EMAIL_PROVIDER: "gmail",
      });
    } else if (process.env.RESEND_API_KEY || process.env.RESEND_FROM) {
      mailer = { provider: "resend", config: resendConfig(process.env) };
    }
  }
  if (
    secure &&
    !demo &&
    ((!relay && !mailer) || !origin.startsWith("https://"))
  )
    throw Error(
      "Configure an HTTPS client origin and either Resend or an HTTPS mail relay",
    );
  await start(
    MONGODB_URI,
    {
      relay,
      mailer,
      secret: JWT_SECRET,
      mfaKey:
        secure && !demo
          ? mfaStorageKey(process.env.MFA_ENCRYPTION_KEY, JWT_SECRET)
          : undefined,
      domain: COLLEGE_DOMAIN.toLowerCase(),
      origin,
      secure,
      simulator,
      demo,
    },
    environment,
  );
}
