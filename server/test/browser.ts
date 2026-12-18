import { MongoMemoryReplSet } from "mongodb-memory-server-core";
import mongoose from "mongoose";
import { randomUUID } from "node:crypto";

import { connect } from "../src/db.ts";
import { seed } from "../src/seed.ts";
import { createApp } from "../src/app.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const rs = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
const origin = "http://127.0.0.1:4191";
process.env.SERVE_WEB = "true";
const { server, io, tick } = createApp({
  origin,
  secret: randomUUID(),
  domain: "campus.test",
  secure: false,
  simulator: true,
  demo: true,
});

let timer: NodeJS.Timeout | undefined;
try {
  await connect(rs.getUri("browser"));
  await seed("campus.test");
  await new Promise<void>((resolve) =>
    server.listen(4191, "127.0.0.1", resolve),
  );
  timer = setInterval(() => void tick(), 15000);
  for (const script of ["flows", "visual"]) {
    const result = await promisify(execFile)(
      process.execPath,
      ["client/tests/" + script + ".mjs"],
      { env: { ...process.env, TEST_ORIGIN: origin }, timeout: 90000 },
    );
    console.log(result.stdout);
  }
} finally {
  clearInterval(timer);

  await io.close();
  await mongoose.disconnect();
  await rs.stop();
}
