import "dotenv/config";
import { pathToFileURL } from "node:url";
import mongoose from "mongoose";
import { createApp } from "./app.ts";
import { connect } from "./db.ts";
import type { Config } from "./auth.ts";
export async function start(
  uri: string,
  cfg: Config,
  cleanup?: () => Promise<void>,
) {
  await connect(uri);
  const { server, tick, io } = createApp(cfg);
  const port = Number(process.env.PORT || 4000);
  const host = cfg.secure ? "0.0.0.0" : "127.0.0.1";
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await tick();
    } catch (e) {
      console.error("Job failed", e instanceof Error ? e.name : "unknown");
    } finally {
      running = false;
    }
  }, 15000);
  server.listen(port, host, () =>
    console.log("QLess API listening on " + host + ":" + port + "/api"),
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
    COLLEGE_DOMAIN,
    NODE_ENV,
    SIMULATED_GATEWAY,
  } = process.env;
  const secure = NODE_ENV === "production",
    simulator = SIMULATED_GATEWAY === "true";
  if (
    !MONGODB_URI ||
    !JWT_SECRET ||
    JWT_SECRET.length < 32 ||
    !CLIENT_ORIGIN ||
    !COLLEGE_DOMAIN
  )
    throw Error("Configure .env using .env.example");
  if (secure && simulator)
    throw Error("Simulator is restricted to local development");
  const { MAIL_RELAY_URL, MAIL_RELAY_TOKEN } = process.env;
  const relay =
    MAIL_RELAY_URL && MAIL_RELAY_TOKEN
      ? { url: MAIL_RELAY_URL, token: MAIL_RELAY_TOKEN }
      : undefined;
  if (relay && new URL(relay.url).protocol !== "https:")
    throw Error("Email relay requires HTTPS");
  if (secure && (!relay || !CLIENT_ORIGIN.startsWith("https://")))
    throw Error("Configure an HTTPS client origin and mail relay");
  await start(MONGODB_URI, {
    relay,
    secret: JWT_SECRET,
    domain: COLLEGE_DOMAIN,
    origin: CLIENT_ORIGIN,
    secure,
    simulator,
  });
}
