import "dotenv/config";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { start } from "./main.ts";
if (
  process.env.NODE_ENV === "production" ||
  ["live", "staging"].includes(process.env.QLESS_ENV ?? "")
)
  throw Error("Local demo is unavailable in a hosted environment");

const dbDir = path.resolve(process.cwd(), ".qless-db");
if (!existsSync(dbDir)) mkdirSync(dbDir, { recursive: true });

const secretPath = path.join(dbDir, ".jwt-secret");
let jwtSecret = process.env.DEMO_JWT_SECRET?.trim();
if (!jwtSecret || jwtSecret.length < 32) {
  if (existsSync(secretPath)) {
    jwtSecret = readFileSync(secretPath, "utf8").trim();
  } else {
    jwtSecret = randomBytes(32).toString("hex");
    writeFileSync(secretPath, jwtSecret, {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    });
  }
}

const externalUri = process.env.DEMO_MONGODB_URI?.trim();
let rs: MongoMemoryReplSet | null = null;
let uri = externalUri || "";

if (!externalUri) {
  rs = await MongoMemoryReplSet.create({
    replSet: {
      count: 1,
      storageEngine: "wiredTiger",
      ...(process.platform !== "win32" ? { args: ["--nounixsocket"] } : {}),
      ip: "127.0.0.1",
    },
    instanceOpts: [
      {
        dbPath: dbDir,
        port: 27018,
      },
    ],
  });
  uri = rs.getUri("qless");
}

try {
  await start(
    uri,
    {
      secret: jwtSecret,
      domain: "campus.test",
      origin: process.env.CLIENT_ORIGIN ?? "http://localhost:5173",
      secure: false,
      simulator: true,
      demo: true,
    },
    "demo",
    async () => {
      if (rs) await rs.stop();
    },
  );
} catch (e) {
  if (rs) await rs.stop();
  throw e;
}
