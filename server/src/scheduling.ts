import type { Shop } from "@qless/shared";
import { schedule } from "@qless/shared";
import { db, type Session } from "./db.ts";
export {
  schedule,
  minute,
  interval,
  day,
  midnight,
  businessDay,
  unfinished,
  pending,
  observe,
  learn,
  estimates,
} from "@qless/shared";
export async function availability(shop: Shop, now: number, session?: Session) {
  const orders = await db()
    .orders.find(
      {
        shopId: shop._id,
        $or: [
          { deadline: { $gt: now } },
          { status: { $in: ["ACCEPTED", "PREPARING"] } },
        ],
      },
      {
        session,
        projection: { deadline: 1, status: 1, weight: 1, items: 1, spent: 1 },
      },
    )
    .toArray();
  const holds = await db()
    .intents.find(
      { shopId: shop._id, state: "PENDING", expiresAt: { $gt: now } },
      { session },
    )
    .toArray();
  return schedule(shop, orders, holds, now);
}
