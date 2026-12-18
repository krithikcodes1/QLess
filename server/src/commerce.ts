import { reverse } from "./refunds.ts";
import { randomUUID, createHash } from "node:crypto";
import {
  type BasketLine,
  type Shop,
  type Order,
  booking,
  z,
} from "@qless/shared";
import {
  audit,
  db,
  ensure,
  lockShop,
  transaction,
  type Session,
  type Intent,
} from "./db.ts";
import { availability, businessDay, midnight, interval } from "./scheduling.ts";

// Avoid a write-conflict retry storm in one process. MongoDB remains authoritative
// when requests arrive on different instances or different shops share a wallet.
const queues = new Map<string, Promise<void>>();
export async function serialize<T>(key: string, fn: () => Promise<T>) {
  const prev = queues.get(key);
  let done!: () => void;
  const turn = new Promise<void>((resolve) => {
    done = resolve;
  });
  queues.set(key, turn);
  try {
    await prev;
    return await fn();
  } finally {
    done();
    if (queues.get(key) === turn) queues.delete(key);
  }
}
export async function once<T>(
  scope: string,
  key: string | undefined,
  body: unknown,
  fn: (s: Session) => Promise<T>,
) {
  ensure(
    key && /^[a-zA-Z0-9_-]{8,100}$/.test(key),
    "IDEMPOTENCY_KEY_REQUIRED",
    400,
  );
  const _id = scope + ":" + key;
  const hash = createHash("sha256").update(JSON.stringify(body)).digest("hex");
  const replay = (receipt: { hash: string; result: unknown }) => {
    ensure(receipt.hash === hash, "KEY_REUSED");
    return { value: receipt.result as T, replay: true };
  };
  return serialize(_id, async () => {
    try {
      return await transaction(async (session) => {
        const old = await db().receipts.findOne({ _id }, { session });
        if (old) return replay(old);
        const result = await fn(session);
        await db().receipts.insertOne({ _id, hash, result }, { session });
        return { value: result, replay: false };
      });
    } catch (e) {
      const old = await db().receipts.findOne({ _id });
      if (old) return replay(old);
      throw e;
    }
  });
}
export async function deposit(
  userId: string,
  amount: number,
  kind: "online" | "cash",
  actor: string,
  ref: string,
  session: Session,
  timing: { handlingMs?: number; waitMs?: number } = {},
) {
  const d = db(),
    at = Date.now();
  const limits = await d.campus.findOne({ _id: "main" }, { session });
  const credits = await d.ledger
    .find(
      { userId, kind: { $in: ["cash", "online"] }, at: { $gte: midnight(at) } },
      { session },
    )
    .toArray();
  ensure(
    credits.reduce((sum, v) => sum + v.delta, amount) <=
      (limits?.dailyLimit ?? 100000),
    "DAILY_LIMIT",
  );
  const update = await d.users.updateOne(
    {
      _id: userId,
      balance: { $lte: (limits?.balanceLimit ?? 200000) - amount },
    },
    { $inc: { balance: amount } },
    { session },
  );
  ensure(update.matchedCount, "BALANCE_LIMIT");
  await d.ledger.insertOne(
    {
      ...timing,
      _id: randomUUID(),
      userId,
      delta: amount,
      kind,
      actor,
      ref,
      at,
    },
    { session },
  );
  return { userId, amount, ref };
}
export async function quote(
  shopId: string,
  items: z.infer<typeof booking>["items"],
  session?: Session,
) {
  const menu = await db()
    .menu.find(
      {
        shopId,
        _id: { $in: items.map((i) => i.itemId) },
        archived: { $ne: true },
        available: true,
      },
      { session },
    )
    .toArray();
  const lines = items.map((i) => {
    const food = menu.find((m) => m._id === i.itemId);
    ensure(food, "ITEM_UNAVAILABLE");
    ensure(food.pricePaise === i.pricePaise, "PRICE_CHANGED");
    return { ...i, name: food.name, prepWeight: food.prepWeight };
  });
  return {
    lines,
    weight: lines.reduce((n, i) => n + i.prepWeight * i.quantity, 0),
    total: lines.reduce((n, i) => n + i.pricePaise * i.quantity, 0),
  };
}
async function issue(
  shop: Shop,
  customerId: string,
  deadline: number,
  items: BasketLine[],
  weight: number,
  totalPaise: number,
  session: Session,
  wallet: boolean,
) {
  const d = db(),
    createdAt = Date.now(),
    day = businessDay(createdAt),
    _id = randomUUID();
  if (wallet) {
    const debit = await d.users.updateOne(
      { _id: customerId, balance: { $gte: totalPaise } },
      { $inc: { balance: -totalPaise } },
      { session },
    );
    ensure(debit.matchedCount, "INSUFFICIENT_FUNDS");
    await d.ledger.insertOne(
      {
        _id: randomUUID(),
        userId: customerId,
        delta: -totalPaise,
        kind: "purchase",
        ref: _id,
        actor: customerId,
        at: createdAt,
      },
      { session },
    );
  }
  const counter = await d.counters.findOneAndUpdate(
    { _id: shop._id + day },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: "after", session },
  );
  const token = shop.code + "-" + String(counter!.seq).padStart(3, "0");
  const order: Order = {
    _id,
    shopId: shop._id,
    customerId,
    deadline,
    items,
    weight,
    totalPaise,
    createdAt,
    day,
    token,
    status: "ACCEPTED",
    history: [{ at: createdAt, status: "ACCEPTED", actor: customerId }],
  };
  await d.orders.insertOne(order, { session });
  await audit(shop._id, customerId, "ACCEPTED", { orderId: _id }, session);
  return order;
}
export async function place(
  shopId: string,
  customerId: string,
  input: z.infer<typeof booking>,
  guest: boolean,
  session: Session,
) {
  const shop = await lockShop(shopId, session);
  ensure(!shop.suspended && !shop.paused, "SHOP_PAUSED");
  const { lines, weight, total } = await quote(shopId, input.items, session);
  const now = Date.now(),
    slots = await availability(shop, now, session);
  const fits = slots.filter((s) => s.remaining >= weight);
  ensure(
    fits.some((s) => s.deadline === input.deadline),
    "SLOT_UNAVAILABLE",
    409,
    {
      alternatives: fits.filter((s) => s.deadline > input.deadline).slice(0, 3),
    },
  );
  if (!guest)
    return issue(
      shop,
      customerId,
      input.deadline,
      lines,
      weight,
      total,
      session,
      true,
    );
  const intent: Intent = {
    _id: randomUUID(),
    shopId,
    customerId,
    deadline: input.deadline,
    weight,
    items: lines,
    amount: total,
    state: "PENDING",
    expiresAt: Math.min(now + 120000, input.deadline),
  };
  await db().intents.insertOne(intent, { session });
  return intent;
}
// Test gateway only. The simulator owns both payment and reversal outcomes.
export async function settle(intentId: string, session: Session) {
  const d = db(),
    i = await d.intents.findOne({ _id: intentId }, { session });
  ensure(i, "INTENT_NOT_FOUND", 404);
  if (i.state === "PAID" || i.state === "REFUNDED")
    return { value: i, replay: true };
  const shop = i.shopId ? await lockShop(i.shopId, session) : null;
  if (
    i.expiresAt <= Date.now() ||
    i.state === "FAILED" ||
    i.state === "EXPIRED"
  )
    i.state = "REFUNDED";
  else if (shop) {
    const available = await d.menu.countDocuments(
      {
        shopId: shop._id,
        archived: { $ne: true },
        available: true,
        _id: { $in: i.items!.map((line) => line.itemId) },
      },
      { session },
    );
    if (available !== i.items!.length) i.state = "REFUNDED";
    else {
      const order = await issue(
        shop,
        i.customerId,
        i.deadline!,
        i.items!,
        i.weight!,
        i.amount,
        session,
        false,
      );
      i.orderId = order._id;
      i.state = "PAID";
    }
  } else {
    await deposit(
      i.customerId,
      i.amount,
      "online",
      "simulator",
      i._id,
      session,
    );
    i.state = "PAID";
  }
  if (i.state === "REFUNDED") i.refunded = i.amount;
  await d.intents.replaceOne({ _id: i._id }, i, { session });
  return { value: i, replay: false };
}
export async function transition(
  shopId: string,
  orderId: string,
  actor: string,
  action:
    "PREPARING" | "READY" | "COLLECTED" | "CANCELLED_BY_STAFF" | "EXPIRED",
  session: Session,
  reason?: string,
) {
  const d = db(),
    o = await d.orders.findOne({ _id: orderId, shopId }, { session });
  ensure(o, "ORDER_NOT_FOUND", 404);
  const at = Date.now();
  switch (action) {
    case "PREPARING":
      ensure(o.status === "ACCEPTED", "INVALID_TRANSITION");
      break;
    case "READY":
      ensure(o.status === "PREPARING", "INVALID_TRANSITION");
      o.readyAt = at;
      o.expiresAt = Math.max(at, o.deadline) + interval;
      break;
    case "COLLECTED":
      ensure(o.status === "READY" && o.expiresAt! > at, "NOT_COLLECTIBLE");
      break;
    case "EXPIRED":
      ensure(o.status === "READY" && o.expiresAt! <= at, "NOT_EXPIRED");
      break;
    case "CANCELLED_BY_STAFF":
      ensure(
        o.status === "ACCEPTED" || o.status === "PREPARING",
        "INVALID_TRANSITION",
      );
      ensure(reason, "REASON_REQUIRED", 400);
      await reverse(o, actor, reason, session);
      await d.orders.replaceOne({ _id: orderId }, o, { session });
      return o;
  }
  o.status = action;
  o.history.push({ status: action, actor, at, reason });
  await d.orders.replaceOne({ _id: orderId }, o, { session });
  await audit(shopId, actor, action, { orderId, reason }, session);
  return o;
}
