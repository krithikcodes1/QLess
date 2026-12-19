import "dotenv/config";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { connect, db } from "./db.ts";
import { start } from "./main.ts";
import { seed } from "./seed.ts";
import mongoose from "mongoose";

const dbDir = path.resolve(process.cwd(), ".qless-db");
if (!existsSync(dbDir)) mkdirSync(dbDir, { recursive: true });

const secretPath = path.join(dbDir, ".jwt-secret");
let jwtSecret = process.env.JWT_SECRET?.trim();
if (!jwtSecret || jwtSecret.length < 32) {
  if (existsSync(secretPath)) {
    jwtSecret = readFileSync(secretPath, "utf8").trim();
  } else {
    jwtSecret = randomBytes(32).toString("hex");
    writeFileSync(secretPath, jwtSecret, "utf8");
  }
}

const externalUri = process.env.MONGODB_URI?.trim();
let rs: MongoMemoryReplSet | null = null;
let uri = externalUri || "";

if (!externalUri) {
  rs = await MongoMemoryReplSet.create({
    replSet: {
      count: 1,
      storageEngine: "wiredTiger",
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
  await connect(uri);
  const hasUsers = await db().users.countDocuments();
  const hasShops = await db().shops.countDocuments();
  if (!hasUsers && !hasShops) {
    await seed("campus.test");
  } else {
    console.log(
      `Loaded persistent database (${hasUsers} users, ${hasShops} shops) from ${externalUri ? "MONGODB_URI" : ".qless-db"}`,
    );
  }
  await mongoose.disconnect();

  const isDemo = process.env.DEMO_MODE === "true";
  const isSimulator = process.env.SIMULATED_GATEWAY !== "false" || isDemo;

  await start(
    uri,
    {
      secret: jwtSecret,
      domain: process.env.COLLEGE_DOMAIN || "campus.test",
      origin: process.env.CLIENT_ORIGIN ?? "http://localhost:5173",
      secure: false,
      simulator: isSimulator,
      demo: isDemo,
    },
    async () => {
      if (rs) await rs.stop();
    },
  );
} catch (e) {
  if (rs) await rs.stop();
  throw e;
}
