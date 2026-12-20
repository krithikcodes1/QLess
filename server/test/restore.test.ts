import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import mongoose from "mongoose";
import { expect, test } from "vitest";
import { connect, db, transaction } from "../src/db.ts";
import { bindDatabase } from "../src/environment.ts";
import { seed } from "../src/seed.ts";
import { testReplica } from "./replica.ts";

async function inventory() {
  const result: Record<string, unknown> = {};
  for (const collection of Object.values(db())) {
    result[collection.collectionName] = await collection
      .find({})
      .sort({ _id: 1 })
      .toArray();
  }
  return result;
}

test("a stopped replica restores into a fresh directory with records, indexes and transactions intact", async () => {
  const root = await mkdtemp(join(tmpdir(), "qless-restore-"));
  const source = join(root, "source");
  const backup = join(root, "backup");
  const restored = join(root, "restored");
  let rs: Awaited<ReturnType<typeof testReplica>> | undefined;
  try {
    await mkdir(source);
    rs = await testReplica({ dbPath: source });
    const port = rs.servers[0].instanceInfo!.port;
    await connect(rs.getUri("exercise"));
    await bindDatabase("demo");
    await seed("campus.test");
    const d = db();
    const student = (await d.users.findOne({ email: "student@campus.test" }))!;
    const item = (await d.menu.findOne({}))!;
    const now = Date.now();
    const orderId = randomUUID();
    const userId = student._id;
    await transaction(async (session) => {
      await d.orders.insertOne(
        {
          _id: orderId,
          customerId: userId,
          shopId: item.shopId,
          token: "CB-042",
          deadline: now + 600000,
          day: "2026-12-20",
          createdAt: now,
          weight: item.prepWeight,
          items: [
            {
              itemId: item._id,
              prepWeight: item.prepWeight,
              name: item.name,
              quantity: 1,
              pricePaise: item.pricePaise,
            },
          ],
          totalPaise: item.pricePaise,
          status: "ACCEPTED",
          history: [{ at: now, status: "ACCEPTED", actor: userId }],
        },
        { session },
      );
      await d.users.updateOne(
        { _id: userId },
        { $inc: { balance: -item.pricePaise } },
        { session },
      );
      await d.ledger.insertOne(
        {
          _id: randomUUID(),
          userId,
          ref: orderId,
          actor: userId,
          at: now,
          kind: "purchase",
          delta: -item.pricePaise,
        },
        { session },
      );
    });
    const owner = { tenantId: "main", userId, createdAt: now, updatedAt: now };
    await d.tickets.insertOne({
      ...owner,
      _id: randomUUID(),
      orderId,
      category: "order",
      subject: "Pickup time",
      description: "When is this ready?",
      status: "open",
    });
    await d.deletions.insertOne({
      ...owner,
      _id: randomUUID(),
      status: "pending",
    });
    const expected = await inventory();
    const indexes = await d.users.indexes();
    await mongoose.disconnect();
    await rs.stop({ doCleanup: false, force: false });
    rs = undefined;

    // Copy only a fully stopped synthetic database. The restore gets no access to the original.
    await cp(source, backup, { recursive: true });
    await rm(source, { recursive: true });
    await cp(backup, restored, { recursive: true });
    rs = await testReplica({ dbPath: restored, port });
    // Do not run application startup, which could recreate lost indexes or seed missing records.
    await mongoose.connect(rs.getUri("exercise"), {
      serverSelectionTimeoutMS: 5000,
    });
    expect(await inventory()).toEqual(expected);
    expect(await db().users.indexes()).toEqual(indexes);
    await expect(bindDatabase("live")).rejects.toThrow("Demo data");
    const balance = (await db().ledger.find({ userId }).toArray()).reduce(
      (sum, row) => sum + row.delta,
      0,
    );
    expect((await db().users.findOne({ _id: userId }))?.balance).toBe(balance);
    await transaction(async (session) => {
      await db().tickets.updateOne(
        { orderId },
        { $set: { status: "in_review" } },
        { session },
      );
    });
    expect((await db().tickets.findOne({ orderId }))?.status).toBe("in_review");
  } finally {
    await mongoose.disconnect();
    await rs?.stop();
    await rm(root, { recursive: true, force: true });
  }
}, 90000);
