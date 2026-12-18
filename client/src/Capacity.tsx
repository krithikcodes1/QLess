import { useState } from "react";
import type { Shop, MenuItem } from "@qless/shared";
import { Editor } from "./Adjust";
import { api, time } from "./common";
export type Sample = {
  at: number;
  detail: { samples: number[]; previous: number; throughput: number };
};
export function clockLabel(n: number) {
  return (
    String(Math.floor(n / 60)).padStart(2, "0") +
    ":" +
    String(n % 60).padStart(2, "0")
  );
}
const average = (r: Sample) =>
  r.detail.samples.reduce((a, b) => a + b, 0) / r.detail.samples.length;
export function Learning({
  s,
  learning,
  menu,
}: {
  s: Shop;
  learning: Sample[];
  menu: MenuItem[];
}) {
  const [orders, setOrders] = useState(s.ordersPerSlot),
    [weight, setWeight] = useState(s.averageBasketWeight);
  const [mix, setMix] = useState<Record<string, number>>({});
  const max = Math.max(
    1,
    s.throughput,
    ...learning.map((r) => Math.max(average(r), r.detail.throughput)),
  );
  const recent = learning[0];
  return (
    <section className="insight">
      <span className="label">Kitchen capacity · points / 10 min</span>
      <div className="metrics">
        {[
          ["Owner estimate", s.ordersPerSlot * s.averageBasketWeight],
          ["Learned rate", s.throughput.toFixed(1)],
          ["Bookable · 80%", Math.floor(s.throughput * 0.8)],
          ["Intervals shown", learning.length * 3],
        ].map(([l, v]) => (
          <div key={l}>
            {l}
            <b>{v}</b>
          </div>
        ))}
      </div>
      {recent ? (
        <>
          <p>
            Updated {new Date(recent.at).toLocaleDateString()} at{" "}
            {time(recent.at)}. Three busy intervals averaged{" "}
            {average(recent).toFixed(1)} points. The estimate moved from{" "}
            {recent.detail.previous.toFixed(1)} to{" "}
            {recent.detail.throughput.toFixed(1)} using 30% new evidence and a
            10% change limit.
          </p>
          {learning.length >= 3 &&
            learning
              .slice(0, 3)
              .every(
                (r) =>
                  Math.abs(average(r) - r.detail.previous) >
                  r.detail.previous * 0.15,
              ) && (
              <p className="warning">
                Three readings differ by over 15%. Review staffing and dish
                weights.
              </p>
            )}
          <div className="trend">
            {learning
              .slice()
              .reverse()
              .map((r) => (
                <div key={r.at} title={r.detail.samples.join(" / ")}>
                  <span style={{ height: (average(r) / max) * 90 + "px" }} />
                  <i
                    style={{ height: (r.detail.throughput / max) * 90 + "px" }}
                  />
                  <small>{time(r.at)}</small>
                </div>
              ))}
          </div>
          <small>Orange · observed average. Black · updated rate.</small>
        </>
      ) : (
        <p>
          Waiting for three consecutive busy intervals. Quiet periods leave your
          estimate unchanged.
        </p>
      )}
      <Editor
        button="Configure kitchen"
        title="Kitchen setup"
        save={async (f) => {
          const data = Object.fromEntries(
            [
              "staffCount",
              "openMinute",
              "closeMinute",
              "minThroughput",
              "maxThroughput",
            ].map((k) => [k, Number(f.get(k))]),
          );
          await api(
            "/shops/" + s._id + "/settings",
            { ...data, ordersPerSlot: orders, averageBasketWeight: weight },
            "PATCH",
          );
        }}
      >
        <p>
          Current hours {clockLabel(s.openMinute)} – {clockLabel(s.closeMinute)}{" "}
          IST. Time inputs use minutes from midnight. Use 1440 for end of day.
        </p>
        <div className="fields">
          {(
            [
              "openMinute",
              "closeMinute",
              "staffCount",
              "minThroughput",
              "maxThroughput",
            ] as const
          ).map((k, n) => (
            <label key={k}>
              {
                [
                  "Opening minute",
                  "Closing minute",
                  "Kitchen staff",
                  "Minimum rate",
                  "Maximum rate",
                ][n]
              }
              <input required type="number" name={k} defaultValue={s[k]} />
            </label>
          ))}
          <label>
            Busy orders per 10 min
            <input
              type="number"
              min={1}
              value={orders}
              required
              onChange={(e) => setOrders(+e.target.value)}
            />
          </label>
        </div>
        <details>
          <summary>Calculate using a typical basket</summary>
          {menu.map((m) => (
            <label key={m._id}>
              {m.name} · {m.prepWeight} pts
              <input
                type="number"
                min={0}
                max={50}
                value={mix[m._id] ?? 0}
                onChange={(e) => {
                  const next = { ...mix, [m._id]: +e.target.value };
                  setMix(next);
                  setWeight(
                    menu.reduce(
                      (n, i) => n + (next[i._id] ?? 0) * i.prepWeight,
                      0,
                    ),
                  );
                }}
              />
            </label>
          ))}
        </details>
        <label>
          Average basket points
          <input
            type="number"
            required
            step=".01"
            min=".01"
            value={weight}
            onChange={(e) => setWeight(+e.target.value)}
          />
        </label>
        <b>
          Preview · {Math.floor(orders * weight * 0.8)} bookable points per slot
        </b>
        <p>
          Changing the order count or basket weight resets the learned estimate.
          Finish active orders before changing hours.
        </p>
      </Editor>
    </section>
  );
}
