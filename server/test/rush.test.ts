import { test, expect } from "vitest";
import { policies, defaults, replay, demand } from "@qless/shared";
test("shared arrival stream, reproducible outcomes and conservation across policies", () => {
  for (const seed of [42, 43, 44, 45, 46]) {
    const cfg = { ...defaults, seed };
    expect(demand(cfg)).toEqual(demand({ ...cfg, staff: true, suggest: true }));
    for (const policy of policies) {
      const r = replay(cfg, policy);
      const last = r.at(-1)!;
      expect(
        last.completed + last.soldOut + last.abandoned + last.refused,
      ).toBe(cfg.count);
      expect(last.p95).toBeGreaterThanOrEqual(last.median);
      expect(last.stats.reduce((a, s) => a + s.completed, 0)).toBe(
        last.completed,
      );
      expect(last).toEqual(replay(cfg, policy).at(-1));
    }
  }
});
test("throughput changes only with learning and optional referrals move customers", () => {
  const last = replay(defaults, "QLess").at(-1)!;
  expect(last.stats[0].learning).toBeGreaterThan(0);
  expect(replay(defaults, "Fixed slots").at(-1)!.stats[0].rate).toBe(60);
  expect(last.redirected).toBe(0);
  expect(
    replay({ ...defaults, suggest: true }, "QLess").at(-1)!.redirected,
  ).toBeGreaterThan(0);
});
test("the customer timeline and counters agree even with a slow till and pickup desk", () => {
  for (const cfg of [
    defaults,
    {
      ...defaults,
      count: 250,
      staff: true,
      payments: true,
      slowPickup: true,
      suggest: true,
    },
  ]) {
    for (const policy of policies) {
      const trace = new Map<number, import("@qless/shared").VisitResult>();
      const totals = replay(cfg, policy, trace).at(-1)!;
      expect(trace.size).toEqual(cfg.count);
      const visits = [...trace.values()];
      const served = visits.filter((j) => j.served && j.served <= 600);
      expect(served).toHaveLength(totals.completed);
      expect(visits.filter((j) => j.reason)).toHaveLength(
        totals.abandoned + totals.refused + totals.soldOut,
      );
      for (const j of served) {
        if (policy === "Walk-in")
          expect(j.paid! - j.at).toBeGreaterThanOrEqual(cfg.payments ? 6 : 3);
        else expect(j.paid).toBe(j.at);
        expect(j.served! - j.ready!).toBeGreaterThanOrEqual(
          cfg.slowPickup ? 3 : 1,
        );
      }
      const waits = served
        .map((j) => (j.served! - j.arrival!) / 4)
        .sort((a, b) => a - b);
      expect(waits[Math.ceil(waits.length * 0.95) - 1]).toEqual(totals.p95);
    }
  }
});
