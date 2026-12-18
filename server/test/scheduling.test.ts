import { test, expect } from "vitest";
import type { Order, Shop } from "@qless/shared";
import {
  interval,
  midnight,
  minute,
  schedule,
  observe,
  learn,
} from "../src/scheduling.ts";
const now = midnight(Date.now()) + 60 * minute;
const shop = {
  openMinute: 0,
  closeMinute: 120,
  throughput: 25,
  minThroughput: 10,
  maxThroughput: 40,
  boosts: {},
  reductions: {},
} as Shop;
test("carry-over is deducted once and ready meals retain booked capacity", () => {
  const orders = [
    { deadline: now, weight: 6, status: "ACCEPTED" },
    { deadline: now + interval, weight: 9, status: "READY" },
  ] as Order[];
  const slots = schedule(shop, orders, [], now);
  expect(slots[0]).toMatchObject({ carry: 6, effective: 14, remaining: 5 });
  expect(slots[1]).toMatchObject({ carry: 0, effective: 20, remaining: 20 });
  expect(schedule(shop, [], [], now + 9 * minute)[0].remaining).toBe(2);
});
test("later promises survive reductions and constrain earlier deadlines", () => {
  const s = { ...shop, reductions: { [now + 2 * interval]: 100 } };
  const confirmed = [
    { deadline: now + 2 * interval, status: "ACCEPTED", weight: 16 },
  ] as Order[];
  const slots = schedule(s, confirmed, [], now);
  expect(slots[0].remaining).toBe(4);
  expect(slots[1].remaining).toBe(0);
  expect(slots[2].remaining).toBe(20);
});
test("learning requires continuous demand, bounded adjustment, no collection data", () => {
  const orders = Array.from({ length: 3 }, (_, n) => ({
    createdAt: now + n * interval,
    readyAt: now + (n + 1) * interval,
    weight: 20,
    status: "COLLECTED",
    history: [{ status: "PREPARING", at: now + n * interval }],
  })) as Order[];
  expect(observe(orders, now)).toEqual([20, 20, 20]);
  expect(learn(shop, observe(orders, now))).toBe(23.5);
  orders[1].createdAt += minute;
  expect(learn(shop, observe(orders, now))).toBe(25);
  expect(learn(shop, [1, 1, 1])).toBe(22.5);
  expect(learn(shop, [100, 100, 100])).toBeCloseTo(27.5);
});
import { estimates } from "../src/scheduling.ts";
test("preparation time counts down, confirmed units release overdue work", () => {
  const o = {
    _id: "test",
    deadline: now + interval,
    weight: 10,
    items: [{ prepWeight: 5, quantity: 2, done: 0 }],
    status: "PREPARING",
    history: [{ status: "PREPARING", at: now }],
  } as Order;
  expect(estimates(shop, [o], now + 2 * minute).get("test")).toBe(
    now + 4 * minute,
  );
  o.items[0].done = 1;
  expect(schedule(shop, [o], [], now + interval)[0].carry).toBe(5);
  expect(
    schedule({ ...shop, reductions: { [o.deadline]: 75 } }, [o], [], now)[0]
      .excess,
  ).toBe(5);
});
