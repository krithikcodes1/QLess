import "dotenv/config";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";
import { start } from "./main.ts";
import { localMailer } from "./email.ts";

if (
  process.env.NODE_ENV === "production" ||
  (process.env.QLESS_ENV && process.env.QLESS_ENV !== "development") ||
  process.env.DEMO_MODE === "true"
)
  throw Error("Real inbox testing requires a local development environment.");

const mailer = await localMailer(process.env);
const dbPath = resolve(".qless-verified-db");
mkdirSync(dbPath, { recursive: true, mode: 0o700 });
const rs = await MongoMemoryReplSet.create({
  replSet: {
    count: 1,
    storageEngine: "wiredTiger",
    args: ["--nounixsocket"],
    ip: "127.0.0.1",
  },
  instanceOpts: [{ dbPath, port: 27019 }],
});

try {
  // Use one loopback origin. Never inherit a public host, demo URL or external database.
  process.env.HOST = "127.0.0.1";
  process.env.PORT = "4100";
  process.env.SERVE_WEB = "true";
  await start(
    rs.getUri("qless_verified"),
    {
      secret: randomBytes(32).toString("hex"),
      origin: "http://127.0.0.1:4100",
      domain: "local.invalid",
      localEmail: true,
      secure: false,
      simulator: true,
      demo: false,
      mailer,
    },
    "development",
    () => rs.stop().then(() => undefined),
  );
  console.log(
    `QLess real email verification (${mailer.provider}) · http://127.0.0.1:4100/signin`,
  );
} catch (error) {
  await rs.stop();
  throw error;
}
