import type { Shop, Order } from "./index.ts";
type Intent = {
  state: string;
  expiresAt: number;
  deadline?: number;
  weight?: number;
};
export const minute = 60000,
  interval = 10 * minute,
  day = 1440 * minute;
export const midnight = (now: number) =>
  Math.floor((now + 330 * minute) / day) * day - 330 * minute;
export const businessDay = (now: number) =>
  new Date(now + 330 * minute).toISOString().slice(0, 10);
export function unfinished(o: Order) {
  return Math.max(
    0,
    o.weight -
      (o.items ?? []).reduce((sum, i) => sum + (i.done ?? 0) * i.prepWeight, 0),
  );
}
export function pending(o: Order) {
  return o.status === "ACCEPTED" || o.status === "PREPARING";
}

export function schedule(
  shop: Shop,
  orders: Order[],
  holds: Intent[],
  now: number,
) {
  const start = midnight(now) + shop.openMinute * minute,
    end = midnight(now) + shop.closeMinute * minute;
  const booked = new Map<number, number>(),
    work = new Map<number, number>(),
    held = new Map<number, number>();
  const add = (map: Map<number, number>, deadline: number, points: number) =>
    map.set(deadline, (map.get(deadline) ?? 0) + points);
  let backlog = 0;
  for (const o of orders) {
    const outstanding = unfinished(o);
    if (o.spent && o.deadline > now) add(booked, o.deadline, o.spent);
    if (o.deadline <= now) {
      if (pending(o)) backlog += outstanding;
      continue;
    }
    if (o.status !== "CANCELLED_BY_STAFF") add(booked, o.deadline, o.weight);
    if (pending(o)) add(work, o.deadline, outstanding);
  }
  for (const h of holds)
    if (h.state === "PENDING" && h.expiresAt > now && h.deadline)
      add(held, h.deadline, h.weight!);
  let cumulative = -backlog;
  const slots = [];
  for (let deadline = start + interval; deadline <= end; deadline += interval) {
    if (deadline <= now) continue;
    const base =
      Math.floor(shop.throughput * 0.8) + (shop.boosts[deadline] ?? 0);
    const capacity = Math.floor(
      (base * (100 - (shop.reductions[deadline] ?? 0))) / 100,
    );
    const carry: number = slots.length === 0 ? backlog : 0;
    const effective = Math.max(0, capacity - carry);
    const used = booked.get(deadline) ?? 0,
      reserved = held.get(deadline) ?? 0;
    const timeFraction = Math.min(1, (deadline - now) / interval);
    cumulative +=
      capacity * timeFraction - (work.get(deadline) ?? 0) - reserved;
    slots.push({
      deadline,
      base,
      carry,
      effective,
      excess: Math.max(0, used + reserved + carry - capacity),
      used,
      reserved,
      slack: Math.floor(cumulative),
      remaining:
        shop.paused || shop.suspended
          ? 0
          : Math.max(0, effective - used - reserved),
    });
  }
  // New work also consumes time needed for every subsequent commitment.
  let downstream = Infinity;
  for (const slot of slots.reverse()) {
    downstream = Math.min(downstream, slot.slack);
    slot.remaining = Math.max(0, Math.min(slot.remaining, downstream));
  }
  return slots.reverse();
}
export function learn(shop: Shop, samples: number[]) {
  if (samples.length !== 3 || samples.some((x) => x <= 0))
    return shop.throughput;
  const t = shop.throughput,
    target = 0.7 * t + 0.1 * samples.reduce((a, b) => a + b, 0);
  return Math.max(
    shop.minThroughput,
    t * 0.9,
    Math.min(shop.maxThroughput, t * 1.1, target),
  );
}
// Only learn from windows with continuous outstanding work and recorded preparation.
export function observe(orders: Order[], start: number) {
  // An advance order placed hours ago does not prove that cooks were busy.
  const spans = orders
    .map((order) => {
      const prep = order.history.find((h) => h.status === "PREPARING");
      const planned = (order.deadline ?? order.createdAt) - interval;
      const begin = Math.max(
        order.createdAt,
        Math.min(planned, prep?.at ?? Infinity),
      );
      return { order, prep, begin };
    })
    .sort((a, b) => a.begin - b.begin);
  const samples: number[] = [];
  for (let from = start; from < start + 3 * interval; from += interval) {
    const until = from + interval;
    let covered = from,
      points = 0;
    for (const { order, prep, begin } of spans) {
      const finish =
        order.readyAt ??
        (order.status === "CANCELLED_BY_STAFF"
          ? order.history.at(-1)!.at
          : Infinity);
      if (begin >= until || finish <= from) continue;
      if (begin > covered || order.status === "CANCELLED_BY_STAFF") return [];
      covered = Math.max(covered, finish);
      if (finish <= until) {
        if (!prep || prep.at >= finish || finish - prep.at > 3 * interval)
          return [];
        points += order.weight;
      }
    }
    if (covered < until || !points) return [];
    samples.push(points);
  }
  return samples;
}

// Estimate in deadline order. Do not predict an early finish before work is
// scheduled to start. Show a late estimate even after a deadline is missed.
export function estimates(shop: Shop, orders: Order[], now: number) {
  let cursor = now;
  const result = new Map<string, number>();
  for (const order of orders
    .filter(pending)
    .sort((a, b) => a.deadline - b.deadline || a.createdAt - b.createdAt)) {
    const start =
      order.status === "PREPARING"
        ? now
        : Math.max(now, order.deadline - interval);
    const rate =
      (shop.throughput + (shop.boosts[order.deadline] ?? 0)) *
      (1 - (shop.reductions[order.deadline] ?? 0) / 100);
    const since = order.history.find((h) => h.status === "PREPARING")?.at;
    const duration = interval / Math.max(1, rate);
    // Timed progress is an ETA hint only. Capacity uses confirmed item completions.
    const elapsed = since === undefined ? 0 : Math.max(0, now - since);
    const remaining = Math.min(
      unfinished(order) * duration,
      Math.max(0, order.weight * duration - elapsed),
    );
    cursor = Math.max(start, cursor) + Math.ceil(remaining);
    result.set(order._id, cursor);
  }
  return result;
}
