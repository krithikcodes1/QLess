import { MongoMemoryReplSet } from "mongodb-memory-server-core";
import { randomBytes } from "node:crypto";
import { connect } from "./db.ts";
import { start } from "./main.ts";
import { seed } from "./seed.ts";
import mongoose from "mongoose";
const rs = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
try {
  const uri = rs.getUri("qless");
  await connect(uri);
  await seed("campus.test");
  await mongoose.disconnect();
  await start(
    uri,
    {
      secret: randomBytes(32).toString("hex"),
      domain: "campus.test",
      origin: process.env.CLIENT_ORIGIN ?? "http://localhost:5173",
      secure: false,
      simulator: true,
      demo: true,
    },
    async () => {
      await rs.stop();
    },
  );
} catch (e) {
  await rs.stop();
  throw e;
}
