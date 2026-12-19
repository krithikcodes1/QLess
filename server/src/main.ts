import "dotenv/config";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import mongoose from "mongoose";
import { createApp } from "./app.ts";
import { connect, db } from "./db.ts";
import { seed } from "./seed.ts";
import { logEvent, withDistributedLock } from "./infra.ts";
import type { Config } from "./auth.ts";
export async function start(
  uri: string,
  cfg: Config,
  cleanup?: () => Promise<void>,
) {
  await connect(uri);
  if (
    cfg.demo &&
    !(await db().users.countDocuments()) &&
    !(await db().shops.countDocuments())
  ) {
    await seed(cfg.domain);
  }
  const { server, tick, io } = createApp(cfg);
  const port = Number(process.env.PORT || 4000);
  const host =
    process.env.HOST || (cfg.secure || cfg.demo ? "0.0.0.0" : "127.0.0.1");
  const instanceId = randomUUID();
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await withDistributedLock("qless:tick", instanceId, 14000, tick);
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
    NODE_ENV,
    SIMULATED_GATEWAY,
    DEMO_MODE,
  } = process.env;
  const origin = (CLIENT_ORIGIN || RENDER_EXTERNAL_URL || "").replace(
    /\/$/,
    "",
  );
  const demo = DEMO_MODE === "true";
  const secure = NODE_ENV === "production";
  const simulator = SIMULATED_GATEWAY === "true" || demo;
  if (
    !MONGODB_URI ||
    !JWT_SECRET ||
    JWT_SECRET.length < 32 ||
    !origin ||
    !COLLEGE_DOMAIN
  )
    throw Error("Configure .env using .env.example");
  if (secure && !demo && simulator)
    throw Error("Simulator is restricted to local development");
  const { MAIL_RELAY_URL, MAIL_RELAY_TOKEN } = process.env;
  const relay =
    MAIL_RELAY_URL && MAIL_RELAY_TOKEN
      ? { url: MAIL_RELAY_URL, token: MAIL_RELAY_TOKEN }
      : undefined;
  if (relay && new URL(relay.url).protocol !== "https:")
    throw Error("Email relay requires HTTPS");
  if (secure && !demo && (!relay || !origin.startsWith("https://")))
    throw Error("Configure an HTTPS client origin and mail relay");
  await start(MONGODB_URI, {
    relay,
    secret: JWT_SECRET,
    domain: COLLEGE_DOMAIN,
    origin,
    secure,
    simulator,
    demo,
  });
}
