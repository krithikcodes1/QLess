import type { Router } from "express";
import { id, z, type Order } from "@qless/shared";
import { current, staff, type Config } from "./auth.ts";
import { audit, db, ensure, lockShop } from "./db.ts";
import { once } from "./commerce.ts";
import { reverse } from "./refunds.ts";
import { pending } from "./scheduling.ts";
export function exceptions(
  api: Router,
  cfg: Config,
  emit: (o: Order) => void,
  changed: (shopId: string) => void,
) {
  const base = "/shops/:shopId";
  const reason = z.string().trim().min(1).max(200);
  api.post(base + "/orders/:orderId/adjust", async (req, res) => {
    const shopId = id.parse(req.params.shopId),
      orderId = id.parse(req.params.orderId),
      u = await current(req, cfg);
    const input = z
      .strictObject({
        itemId: id,
        quantity: z.int().min(1),
        action: z.enum(["finish", "refund"]),
        reason: reason.optional(),
      })
      .parse(req.body);
    const result = await once(
      "adjust:" + u._id,
      req.get("Idempotency-Key"),
      { shopId, orderId, input },
      async (session) => {
        const s = await lockShop(shopId, session);
        staff(s, u);
        const o = await db().orders.findOne(
          { _id: orderId, shopId },
          { session },
        );
        ensure(o && pending(o), "ORDER_CLOSED");
        if (input.action === "finish") {
          const food = o.items.find((i) => i.itemId === input.itemId);
          ensure(
            o.status === "PREPARING" &&
              food &&
              input.quantity <= food.quantity - (food.done ?? 0),
            "INVALID_QUANTITY",
          );
          food.done = (food.done ?? 0) + input.quantity;
          await audit(
            shopId,
            u._id,
            "ITEM_FINISHED",
            { orderId, ...input },
            session,
          );
        } else {
          ensure(input.reason, "REASON_REQUIRED", 400);
          await reverse(o, u._id, input.reason, session, input);
        }
        await db().orders.replaceOne({ _id: orderId }, o, { session });
        return o;
      },
    );
    if (!result.replay) emit(result.value);
    res.json(result.value);
  });
  api.post(base + "/close", async (req, res) => {
    const shopId = id.parse(req.params.shopId),
      u = await current(req, cfg);
    const input = z
      .strictObject({ reason, refundReady: z.boolean() })
      .parse(req.body);
    const result = await once(
      "close:" + u._id,
      req.get("Idempotency-Key"),
      { shopId, input },
      async (session) => {
        staff(await lockShop(shopId, session), u, true);
        const d = db();
        await d.shops.updateOne(
          { _id: shopId },
          { $set: { paused: true, learningSince: Date.now() } },
          { session },
        );
        await d.intents.updateMany(
          { shopId, state: "PENDING" },
          { $set: { state: "EXPIRED" } },
          { session },
        );
        const orders = await d.orders
          .find(
            {
              shopId,
              $or: [
                { status: { $in: ["ACCEPTED", "PREPARING"] } },
                ...(input.refundReady
                  ? [
                      {
                        status: "READY" as const,
                        expiresAt: { $gt: Date.now() },
                      },
                    ]
                  : []),
              ],
            },
            { session },
          )
          .toArray();
        for (const o of orders) {
          await reverse(o, u._id, input.reason, session);
          await d.orders.replaceOne({ _id: o._id }, o, { session });
        }
        await audit(
          shopId,
          u._id,
          "EMERGENCY_CLOSURE",
          { ...input, count: orders.length },
          session,
        );
        return orders.map((o) => o._id);
      },
    );
    if (!result.replay) {
      changed(shopId);
      for (const o of await db()
        .orders.find({ _id: { $in: result.value } })
        .toArray())
        emit(o);
    }
    res.json({ refunded: result.value.length });
  });
}
