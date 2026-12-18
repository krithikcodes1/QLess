import { dishes, outlets } from "@qless/shared";
import "dotenv/config";
import mongoose from "mongoose";
import { randomBytes, randomUUID } from "node:crypto";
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
  for (const [index, { code, name, capacity, foods }] of outlets.entries()) {
    const owner = index === 0 ? "owner" : "owner" + (index + 1);
    const shopId = randomUUID();
    await d.shops.insertOne({
      _id: shopId,
      name,
      code,
      ownerId: accounts[owner],
      kitchen: code === "CB" ? [accounts.kitchen] : [],
      openMinute: 0,
      closeMinute: 1440,
      staffCount: 5,
      ordersPerSlot: capacity / 5,
      averageBasketWeight: 5,
      minThroughput: 10,
      maxThroughput: 100,
      throughput: capacity,
      learningSince: Date.now(),
      paused: false,
      revision: 0,
      reductions: {},
      boosts: {},
    });
    await d.menu.insertMany(
      foods.map((n, i) => {
        const [name, category, , price, prepWeight] = dishes[n];
        return {
          _id: randomUUID(),
          shopId,
          name,
          category,
          pricePaise: (price + (i > 1 ? index * 5 : 0)) * 100,
          prepWeight,
          available: !(index === 1 && i === 3),
        };
      }),
    );
  }
  console.log(
    "Demo accounts:",
    Object.keys(accounts).join(", "),
    "at @" + domain,
    "password:",
    password,
    "PIN:",
    pin,
  );
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.env.NODE_ENV === "production" || !process.env.MONGODB_URI)
    throw Error("Use an empty development replica set");
  await connect(process.env.MONGODB_URI);
  try {
    await seed(process.env.COLLEGE_DOMAIN ?? "campus.test");
  } finally {
    await mongoose.disconnect();
  }
}
