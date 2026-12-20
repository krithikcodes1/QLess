import { test, expect } from "vitest";
import mongoose from "mongoose";
import { testReplica } from "./replica.ts";
import { db, connect } from "../src/db.ts";
import { bindDatabase } from "../src/environment.ts";
import { importCatalog, importVerifiedShops } from "../src/import-shops.ts";
import { sampleShop } from "../src/sample-catalog.ts";
import { createUser } from "../src/auth.ts";
import { outlets } from "@qless/shared";

test("sample shops import only into development, roll back conflicts and preserve accounts and menus on rerun", async () => {
  const rs = await testReplica();
  try {
    await connect(rs.getUri("fixture"));
    const d = db();
    await expect(importVerifiedShops()).rejects.toThrow("local verified");
    await expect(importCatalog()).rejects.toThrow("marked development");
    await bindDatabase("development");
    const user = await createUser({
      email: "sample@campus.test",
      password: "catalog-test",
      pin: "1234",
    });
    const conflict = sampleShop(4, user._id).shop;
    await d.shops.insertOne(conflict);
    await expect(importCatalog()).rejects.toThrow("already in use");
    expect(await d.shops.countDocuments()).toBe(1);
    expect(await d.menu.countDocuments()).toBe(0);
    await d.shops.deleteOne({ _id: conflict._id });
    expect(await importCatalog()).toEqual({
      shopsAdded: 5,
      menuItemsAdded: 20,
    });
    const shops = await d.shops.find().sort({ code: 1 }).toArray();
    const menu = await d.menu.find().sort({ _id: 1 }).toArray();
    expect(shops.map((s) => s.code)).toEqual(outlets.map((o) => o.code).sort());
    for (const shop of shops) {
      expect(shop.ownerId).not.toEqual(user._id);
      expect(shop.kitchen).toEqual([]);
      expect(menu.filter((m) => m.shopId === shop._id)).toHaveLength(4);
    }
    expect(await importCatalog()).toEqual({ shopsAdded: 0, menuItemsAdded: 0 });
    expect(await d.menu.find().sort({ _id: 1 }).toArray()).toEqual(menu);
    expect(await d.users.find().toArray()).toEqual([user]);
    expect(await d.ledger.countDocuments()).toBe(0);
    expect(await d.invitations.countDocuments()).toBe(0);
  } finally {
    await mongoose.disconnect();
    await rs.stop();
  }
}, 60000);
