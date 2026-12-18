import { randomUUID } from "node:crypto";
import type { Order } from "@qless/shared";
import { staff } from "./auth.ts";
import {
  audit,
  db,
  ensure,
  transaction,
  type User,
  type Session,
} from "./db.ts";

// The order is the refund journal. The shop lock and order write protect
// line quantities and the original payment against concurrent adjustments.
export async function reverse(
  o: Order,
  actor: string,
  reason: string,
  session: Session,
  line?: { itemId: string; quantity: number },
) {
  const d = db(),
    at = Date.now();
  const food = line ? o.items.find((m) => m.itemId === line.itemId) : undefined;
  if (line)
    ensure(
      food && line.quantity <= food.quantity - (food.done ?? 0),
      "INVALID_QUANTITY",
    );
  const quantity =
    line?.quantity ?? o.items.reduce((n, i) => n + i.quantity, 0);
  const amount = food ? food.pricePaise * quantity : o.totalPaise;
  ensure(amount > 0 && amount <= o.totalPaise, "INVALID_REFUND");
  const refund: NonNullable<Order["refunds"]>[number] = {
    id: randomUUID(),
    at,
    amount,
    item: food?.name ?? "Remaining order",
    quantity,
    reason,
    state: "COMPLETED" as const,
  };
  if (o.customerId.startsWith("guest:")) {
    const payment = await d.intents.findOne(
      { orderId: o._id, state: "PAID" },
      { session },
    );
    ensure(
      payment && payment.amount - (payment.refunded ?? 0) >= amount,
      "PAYMENT_MISMATCH",
    );
    // Reserve the remaining amount on the order, then settle each journal entry once.
    refund.state = "PENDING";
  } else {
    const credit = await d.users.updateOne(
      { _id: o.customerId },
      { $inc: { balance: amount } },
      { session },
    );
    ensure(credit.matchedCount, "ACCOUNT_MISSING");
    await d.ledger.insertOne(
      {
        _id: refund.id,
        userId: o.customerId,
        delta: amount,
        kind: "refund",
        ref: o._id,
        actor,
        at,
      },
      { session },
    );
  }
  (o.refunds ??= []).push(refund);
  o.totalPaise -= amount;
  if (food) {
    food.quantity -= quantity;
    o.items = o.items.filter((i) => i.quantity);
    o.weight -= food.prepWeight * quantity;
  }
  if (!o.totalPaise) {
    o.spent =
      o.status === "READY"
        ? o.weight
        : o.items.reduce((n, i) => n + (i.done ?? 0) * i.prepWeight, 0);
    o.status = "CANCELLED_BY_STAFF";
    o.history.push({ status: o.status, actor, at, reason });
  }
  await audit(
    o.shopId,
    actor,
    "REFUND",
    { orderId: o._id, ...refund },
    session,
  );
}
export async function processRefund(
  orderId: string,
  refundId: string,
  action: "complete" | "fail" | "retry",
  user?: User,
) {
  return transaction(async (session) => {
    const d = db(),
      order = await d.orders.findOne({ _id: orderId }, { session });
    ensure(
      order?.customerId.startsWith("guest:") && order,
      "NOT_GUEST_ORDER",
      404,
    );
    if (user) {
      const shop = await d.shops.findOne({ _id: order.shopId }, { session });
      ensure(shop, "SHOP_NOT_FOUND", 404);
      staff(shop, user, true);
    }
    const refund = order.refunds?.find((r) => r.id === refundId);
    ensure(refund, "MISSING_REFUND", 404);
    if (
      refund.state === "COMPLETED" ||
      (action === "complete" && refund.state !== "PENDING")
    )
      return refund.state;
    ensure(
      refund.state === (action === "retry" ? "FAILED" : "PENDING"),
      "INVALID_REFUND_STATE",
    );
    if (action === "complete") {
      const p = await d.intents.findOne(
        { orderId: order._id, state: "PAID" },
        { session },
      );
      if (!p || (p.refunded ?? 0) + refund.amount > p.amount)
        refund.state = "FAILED";
      else {
        p.refunded = (p.refunded ?? 0) + refund.amount;
        if (p.refunded === p.amount) p.state = "REFUNDED";
        await d.intents.replaceOne({ _id: p._id }, p, { session });
        refund.state = "COMPLETED";
      }
    } else refund.state = action === "retry" ? "PENDING" : "FAILED";
    await d.orders.updateOne(
      { _id: orderId },
      { $set: { refunds: order.refunds } },
      { session },
    );
    await audit(
      order.shopId,
      user?._id ?? "simulator",
      "REFUND_" + refund.state,
      { orderId, refundId },
      session,
    );
    return refund.state;
  });
}
