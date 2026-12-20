import "dotenv/config";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import mongoose from "mongoose";
import { outlets } from "@qless/shared";
import { db, transaction } from "./db.ts";
import { sampleShop } from "./sample-catalog.ts";

export async function importVerifiedShops() {
  const database = mongoose.connection.db!;
  const options = await database.admin().command({ getCmdLineOpts: 1 });
  const directory = options.parsed?.storage?.dbPath;
  if (
    database.databaseName !== "qless_verified" ||
    !directory ||
    realpathSync(directory) !== realpathSync(".qless-verified-db")
  )
    throw Error("Expected the local verified preview database.");
  return importCatalog();
}

export async function importCatalog() {
  return transaction(async (session) => {
    const d = db();
    const marker = await d.deployment.findOne(
      { _id: "environment", environment: "development" },
      { session },
    );
    if (!marker)
      throw Error("Sample shops require a marked development database.");
    let added = 0,
      items = 0;
    for (const [index, { code }] of outlets.entries()) {
      // A reserved non-login identifier never grants ownership to a student.
      const ownerId = "sample:" + code;
      const existing = await d.shops.findOne({ code }, { session });
      if (existing) {
        if (existing.ownerId !== ownerId)
          throw Error("Shop code already in use: " + code);
        continue;
      }
      if (
        await d.invitations.findOne(
          { role: "owner", "draft.code": code, expires: { $gt: new Date() } },
          { session },
        )
      )
        throw Error("Pending owner invitation for " + code);
      const { shop, menu } = sampleShop(index, ownerId);
      await d.shops.insertOne({ ...shop, tenantId: "main" }, { session });
      await d.menu.insertMany(menu, { session });
      added++;
      items += menu.length;
    }
    return { shopsAdded: added, menuItemsAdded: items };
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (
    process.env.NODE_ENV === "production" ||
    (process.env.QLESS_ENV && process.env.QLESS_ENV !== "development") ||
    process.env.DEMO_MODE === "true"
  )
    throw Error("This command is for the local verified preview only.");
  try {
    await mongoose.connect(
      "mongodb://127.0.0.1:27019/qless_verified?directConnection=true",
      { serverSelectionTimeoutMS: 3000 },
    );
    console.log(await importVerifiedShops());
  } finally {
    await mongoose.disconnect();
  }
}
