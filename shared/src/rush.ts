import {
  schedule,
  learn,
  observe,
  interval,
  minute,
  pending,
} from "./engine.ts";
import type { Shop, Order } from "./index.ts";

export type Scenario = {
  seed: number;
  count: number;
  payments: boolean;
  slowPickup: boolean;
  surge: boolean;
  slow: boolean;
  stock: boolean;
  staff: boolean;
  suggest: boolean;
};
export const defaults: Scenario = {
  seed: 42,
  count: 100,
  payments: false,
  slowPickup: false,
  surge: true,
  slow: true,
  stock: true,
  staff: false,
  suggest: false,
};
export const policies = ["Walk-in", "Fixed slots", "QLess"] as const;
export const start = Date.parse("2026-01-01T12:00:00+05:30");
const step = minute / 4;
export const horizon = 150;
export function demand(c: Scenario) {
  let seed = c.seed;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  return Array.from({ length: c.count }, (_, id) => {
    const t = random(),
      r = random();
    return {
      id,
      at: id ? Math.floor((c.surge && t < 0.42 ? 10 + t * 16 : t * 50) * 4) : 0,
      shop: r < 0.56 ? 0 : r < 0.8 ? 1 : 2,
      weight: 2 + Math.floor(random() * 7),
      special: random() < 0.28,
      canSwitch: random() < 0.55,
      patience: 20 + Math.floor(random() * 30),
    };
  }).sort((a, b) => a.at - b.at);
}
type Visit = ReturnType<typeof demand>[number];
type Job = Order & {
  request: number;
  arrival: number;
  left: number;
  served?: number;
};
const mean = (values: number[]) =>
  values.length ? values.reduce((n, v) => n + v, 0) / values.length : 0;
const quantile = (a: number[], p: number) =>
  a[Math.max(0, Math.ceil(a.length * p) - 1)] ?? 0;

export type VisitResult = {
  at: number;
  arrival?: number;
  shop: number;
  token?: string;
  paid?: number;
  ready?: number;
  served?: number;
  deadline?: number;
  left?: number;
  reason?: string;
};
export function replay(
  c: Scenario,
  policy: (typeof policies)[number],
  trace?: Map<number, VisitResult>,
) {
  const traditional = policy === "Walk-in",
    adaptive = policy === "QLess";
  const people = demand(c);
  const kitchens = [60, 48, 52].map((throughput, i) => ({
    settings: {
      _id: String(i),
      code: ["CB", "CC", "SS"][i],
      openMinute: 720,
      closeMinute: 810,
      throughput,
      minThroughput: 10,
      maxThroughput: 100,
      boosts: {},
      reductions: {},
      paused: false,
    } as Shop,
    jobs: [] as Job[],
    line: [] as Visit[],
    counter: 0,
    free: 0,
    nextStudy: 120,
    learned: 0,
    peak: 0,
    work: 0,
  }));
  const frames = [];
  let refused = 0,
    abandoned = 0,
    soldOut = 0,
    redirected = 0,
    arrived = 0,
    peak = 0;
  const leads: number[] = [],
    waits: number[] = [],
    readyTimes: number[] = [],
    errors: number[] = [];
  let onTime = 0,
    prepared = 0;
  const speed = (k: number, m: number) =>
    [46, 52, 48][k] *
    (k === 0 && m >= 15 && m < 35
      ? (c.slow ? 0.65 : 1) * (c.staff ? 0.65 : 1)
      : 1);
  for (let tick = 0; tick <= horizon * 4; tick++) {
    const now = start + tick * step,
      m = tick / 4;
    const unavailable = (p: Visit, k: number) =>
      c.stock && p.special && k === 0 && m >= 20;
    function leave(p: Visit, reason: string) {
      trace?.set(p.id, {
        at: p.at,
        shop: p.shop,
        arrival: traditional ? p.at : undefined,
        left: tick,
        reason,
      });
    }
    function book(p: Visit) {
      const options = kitchens
        .flatMap(({ settings: s, jobs }, i) => {
          if (i !== p.shop && (!adaptive || !c.suggest || !p.canSwitch))
            return [];
          if (unavailable(p, i)) return [];
          if (traditional) return [{ i, deadline: now + interval }];
          const slot = schedule(
            s,
            adaptive ? jobs : jobs.filter((j) => j.deadline > now),
            [],
            now,
          ).find((t) => t.remaining >= p.weight);
          return slot ? [{ i, deadline: slot.deadline }] : [];
        })
        .sort(
          (a, b) =>
            a.deadline - b.deadline ||
            Number(a.i !== p.shop) - Number(b.i !== p.shop),
        );
      if (!options.length) {
        leave(
          p,
          unavailable(p, p.shop)
            ? "Special sold out"
            : "No feasible pickup slot",
        );
        if (unavailable(p, p.shop)) soldOut++;
        else refused++;
        return;
      }
      const { i, deadline } = options[0];
      if (!traditional && deadline - now > p.patience * minute) {
        leave(p, "Offered time too late");
        abandoned++;
        return;
      }
      if (i !== p.shop) redirected++;
      const k = kitchens[i];
      k.jobs.push({
        _id: String(p.id),
        shopId: String(i),
        customerId: String(p.id),
        items: [],
        totalPaise: 0,
        token:
          k.settings.code + "-" + String(k.jobs.length + 1).padStart(3, "0"),
        day: "2026-01-01",
        createdAt: now,
        status: "ACCEPTED",
        history: [{ status: "ACCEPTED", actor: "sim", at: now }],
        request: p.at,
        deadline,
        weight: p.weight,
        left: p.weight,
        arrival: traditional ? p.at : (deadline - start) / step,
      });
    }
    while (people.length && people[0].at === tick) {
      const p = people.shift()!;
      arrived++;
      if (traditional) kitchens[p.shop].line.push(p);
      else book(p);
    }
    const stats = kitchens.map((k, i) => {
      const { jobs, settings: s, line } = k;
      const actual = speed(i, m);
      if (traditional && line.length) {
        if (k.counter === tick && tick > 0) {
          book(line.shift()!);
          k.counter = 0;
        }
        if (!k.counter) {
          while (line.length && tick - line[0].at >= 4 * line[0].patience) {
            leave(line.shift()!, "Left the ordering line");
            abandoned++;
          }
          if (line.length) k.counter = tick + (c.payments ? 6 : 3);
        }
      }
      if (adaptive && tick === 60 && i === 0 && (c.slow || c.staff)) {
        s.reductions = Object.fromEntries(
          schedule(s, jobs, [], now)
            .slice(0, 2)
            .map((t) => [t.deadline, 40]),
        );
      }
      if (adaptive && tick === k.nextStudy) {
        const samples = observe(jobs, now - 3 * interval);
        s.throughput = learn(s, samples);
        if (samples.length) k.learned++;
        k.nextStudy += samples.length ? 120 : 40;
      }
      const work = jobs
        .filter(pending)
        .sort((a, b) => a.deadline - b.deadline || a.createdAt - b.createdAt);
      let budget = actual / 40;
      for (const order of work) {
        if (budget <= 0) break;
        if (order.status === "ACCEPTED") {
          order.status = "PREPARING";
          order.history.push({ status: "PREPARING", at: now, actor: "sim" });
        }
        const used = Math.min(budget, order.left);
        order.left -= used;
        budget -= used;
        k.work += used;
        if (order.left < 1e-8) {
          order.status = "READY";
          order.readyAt = now + step;
          prepared++;
          if (order.readyAt <= order.deadline) onTime++;
          readyTimes.push((order.readyAt - order.createdAt) / minute);
          if (!traditional) order.arrival = Math.min(order.arrival, tick + 1);
        }
      }
      const pickup =
        k.free > tick
          ? undefined
          : jobs
              .filter(
                (j) =>
                  j.status === "READY" &&
                  j.arrival <= tick &&
                  j.readyAt! <= now,
              )
              .sort((a, b) => a.readyAt! - b.readyAt!)[0];
      if (pickup) {
        pickup.status = "COLLECTED";
        k.free = pickup.served = tick + (c.slowPickup ? 3 : 1);
      }
      for (const j of jobs)
        if (j.served === tick) {
          leads.push((tick - j.request) / 4);
          waits.push((tick - j.arrival) / 4);
        }
      const crowd =
        line.length +
        jobs.filter((j) => (!j.served || j.served > tick) && j.arrival <= tick)
          .length;
      k.peak = Math.max(k.peak, crowd);
      const late = jobs
        .filter((j) => pending(j) && j.deadline <= now)
        .reduce((n, j) => n + j.weight, 0);
      if (tick % 4 === 0 && work.length)
        errors.push(Math.abs(actual - s.throughput));
      return {
        crowd,
        backlog: late,
        rate: s.throughput,
        actual,
        active: jobs.filter(pending).length,
        learning: k.learned,
        completed: jobs.filter((j) => j.served && j.served <= tick).length,
        capacity: traditional
          ? null
          : (schedule(
              s,
              adaptive ? jobs : jobs.filter((j) => j.deadline > now),
              [],
              now,
            )[0]?.remaining ?? 0),
      };
    });
    const crowd = stats.reduce((n, s) => n + s.crowd, 0);
    peak = Math.max(peak, crowd);
    if (tick % 4 === 0) {
      const sorted = [...waits].sort((a, b) => a - b);
      frames.push({
        m,
        stats,
        crowd,
        peak,
        arrived,
        refused,
        abandoned,
        soldOut,
        redirected,
        outstanding: arrived - refused - abandoned - soldOut - waits.length,
        completed: waits.length,
        prepared,
        onTime: prepared ? (100 * onTime) / prepared : 0,
        lead: mean(leads),
        median: quantile(sorted, 0.5),
        p95: quantile(sorted, 0.95),
        meanReady: mean(readyTimes),
        error: mean(errors),
      });
    }
  }
  if (trace)
    for (const k of kitchens) {
      for (const j of k.jobs)
        trace.set(Number(j._id), {
          at: j.request,
          arrival: j.arrival,
          shop: Number(j.shopId),
          token: j.token,
          paid: (j.createdAt - start) / step,
          deadline: traditional ? undefined : (j.deadline - start) / step,
          ready: j.readyAt ? (j.readyAt - start) / step : undefined,
          served: j.served,
        });
      for (const p of k.line)
        trace.set(p.id, { at: p.at, arrival: p.at, shop: p.shop });
    }
  return frames;
}
