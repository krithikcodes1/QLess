import { outlets } from "@qless/shared";
import { sampleShop } from "./sample-catalog.ts";
import "dotenv/config";
import mongoose from "mongoose";
import { randomBytes, randomUUID } from "node:crypto";
import { bindDatabase } from "./environment.ts";
import { connect, db } from "./db.ts";
import { createUser } from "./auth.ts";
import { pathToFileURL } from "node:url";

export async function seed(domain: string) {
  const password = randomBytes(12).toString("hex"),
    pin = "1234";
  const d = db();
  if ((await d.users.countDocuments()) || (await d.shops.countDocuments()))
    throw Error("Demo seed requires an empty database");
  const accounts: Record<string, string> = {};
  for (const name of [
    "admin",
    "counter",
    "owner",
    "kitchen",
    "student",
    "owner2",
    "owner3",
    "owner4",
    "owner5",
  ]) {
    const u = await createUser(
      {
        email: name + "@" + domain,
        password,
        pin,
        ...(name === "student" ? { registerNo: "2025506001" } : {}),
      },
      name === "admin" || name === "counter" ? name : "student",
    );
    accounts[name] = u._id;
  }
  await d.users.updateOne(
    { _id: accounts.student },
    { $set: { balance: 45000 } },
  );
  await d.ledger.insertOne({
    _id: randomUUID(),
    userId: accounts.student,
    delta: 45000,
    ref: "Demo balance",
    actor: "simulator",
    at: Date.now(),
    kind: "online",
  });
  for (const [index, outlet] of outlets.entries()) {
    const owner = index === 0 ? "owner" : "owner" + (index + 1);
    const { shop, menu } = sampleShop(
      index,
      accounts[owner],
      outlet.code === "CB" ? [accounts.kitchen] : [],
    );
    await d.shops.insertOne(shop);
    await d.menu.insertMany(menu);
  }
  console.log("Demo accounts ready. Use the demo role buttons to sign in.");
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (
    process.env.NODE_ENV === "production" ||
    !process.env.DEMO_MONGODB_URI ||
    ["staging", "live"].includes(process.env.QLESS_ENV ?? "")
  )
    throw Error("Use an empty demo replica set with DEMO_MONGODB_URI");
  try {
    await connect(process.env.DEMO_MONGODB_URI, () => bindDatabase("demo"));
    await seed("campus.test");
  } finally {
    await mongoose.disconnect();
  }
}
