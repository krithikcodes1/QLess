import { Journey } from "./Journey";
import type { VisitResult } from "@qless/shared";
import { useEffect, useState, useMemo } from "react";
import {
  defaults,
  replay,
  policies,
  start,
  horizon,
  outlets,
  type Scenario,
} from "@qless/shared";
import { Link } from "react-router-dom";
import {
  ArrowRight,
  RotateCcw,
  Play,
  Pause,
  UsersRound,
  Clock4,
  ChefHat,
  ShoppingBag,
} from "lucide-react";
import { Logo, time } from "./common";
import "./rush.css";

type Frame = ReturnType<typeof replay>[number];
const clock = (m: number) => time(start + m * 60000);
const minutes = (v: number) =>
  Math.floor(v) + "m " + Math.round((v % 1) * 60) + "s";
const totalLost = (f: Frame) => f.abandoned + f.refused + f.soldOut;
const measure = [
  ["Median physical wait", (f: Frame) => minutes(f.median)],
  ["95th percentile wait", (f: Frame) => minutes(f.p95)],
  ["Peak crowd", (f: Frame) => f.peak],
  ["Mean request to handover", (f: Frame) => minutes(f.lead)],
  ["Mean checkout to ready", (f: Frame) => minutes(f.meanReady)],
  ["Ready by deadline", (f: Frame) => f.onTime.toFixed(1) + "%"],
  ["Orders collected", (f: Frame) => f.completed],
  ["No slot fit", (f: Frame) => f.refused],
  ["Abandoned", (f: Frame) => f.abandoned],
  ["Out of stock", (f: Frame) => f.soldOut],
  ["Still waiting", (f: Frame) => f.outstanding],
  ["Total unserved", (f: Frame) => totalLost(f) + f.outstanding],
  ["Throughput error (pts)", (f: Frame) => f.error.toFixed(1)],
] as const;
const colors = ["#c5bfff", "#efbb5a", "#ff6337"];
const scenarios = [
  ["surge", "Lunch rush"],
  ["payments", "Slow cash payments"],
  ["slowPickup", "Pickup delay"],
  ["slow", "Kitchen delay"],
  ["stock", "Sold out"],
  ["staff", "Staff shortage"],
  ["suggest", "Suggest other shops"],
] as const;
function compare(cfg: Scenario) {
  return policies.map((p) => replay(cfg, p));
}
function Plot({ series, m }: { series: Frame[][]; m: number }) {
  const max = Math.max(5, ...series.map((r) => r.at(-1)!.peak));
  return (
    <div className="plot">
      <svg
        viewBox="0 0 600 164"
        role="img"
        aria-label="People waiting at all three shops over time"
        preserveAspectRatio="none"
      >
        {[0, 1, 2, 3].map((n) => (
          <line
            key={n}
            x1="0"
            x2="600"
            y1={155 - n * 47}
            y2={155 - n * 47}
            stroke="#ffffff24"
          />
        ))}
        {series.map((r, i) => (
          <polyline
            key={i}
            fill="none"
            strokeWidth={i === 2 ? 3.5 : 2.5}
            stroke={colors[i]}
            strokeLinejoin="round"
            points={r
              .slice(0, m + 1)
              .map((f) => f.m * 4 + "," + (155 - (f.crowd / max) * 141))
              .join(" ")}
          />
        ))}
        <line
          x1={m * 4}
          x2={m * 4}
          y1="3"
          y2="160"
          stroke="white"
          strokeDasharray="4 4"
        />
      </svg>
      <div className="row between">
        {[0, 50, 100, 150].map((x) => (
          <small key={x}>{clock(x)}</small>
        ))}
      </div>
    </div>
  );
}
export default function Rush({ offline = false }: { offline?: boolean }) {
  const [cfg, configure] = useState(defaults),
    [m, step] = useState(25),
    [running, play] = useState(false),
    [speed, setSpeed] = useState(5);
  const { series, records } = useMemo(() => {
    const records = policies.map(() => new Map<number, VisitResult>());
    return {
      series: policies.map((p, i) => replay(cfg, p, records[i])),
      records,
    };
  }, [cfg]);
  const frames = series.map((r) => r[m]),
    results = series.map((r) => r[horizon]);
  const [batch, save] = useState<Frame[][]>([]);
  const update = (patch: Partial<Scenario>) => {
    configure({ ...cfg, ...patch });
    save([]);
    play(false);
  };
  useEffect(() => {
    if (!running) return;
    const id = setInterval(
      () => step((v) => Math.min(horizon, v + 1)),
      1000 / speed,
    );
    return () => clearInterval(id);
  }, [running, speed]);
  useEffect(() => {
    if (m >= horizon) play(false);
  }, [m]);
  const diff = results[0].median - results[2].median;
  return (
    <main id="top" className="lab">
      <div className="wrap">
        <div className="nav">
          <Logo />
          {offline ? (
            <a href="#customer" className="btn order">
              Customer replay ↓
            </a>
          ) : (
            <Link to="/shops" className="btn order">
              Order food <ArrowRight size={17} />
            </Link>
          )}
        </div>
        <div className="row between labtitle">
          <div>
            <span className="label">
              <span className="pulse" />
              Interactive simulation · 3 shops
            </span>
            <h1>
              Lunch rush <em>lab.</em>
            </h1>
            <p>
              One campus. The same {cfg.count} customers. Three ways to serve
              them.
            </p>
          </div>
          <div className="tabs">
            <label>
              Customers
              <select
                value={cfg.count}
                onChange={(e) => update({ count: +e.target.value })}
              >
                {[40, 100, 150, 250].map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
            <label>
              Seed
              <input
                type="number"
                min={1}
                max={999999}
                value={cfg.seed}
                onChange={(e) =>
                  update({
                    seed: Math.max(
                      1,
                      Math.min(999999, Math.floor(+e.target.value)),
                    ),
                  })
                }
              />
            </label>
          </div>
        </div>
        <div className="tabs triggers">
          {scenarios.map(([k, n]) => (
            <button
              key={k}
              className="choice"
              aria-label={n}
              aria-pressed={cfg[k]}
              onClick={() => update({ [k]: !cfg[k] })}
            >
              {n}
            </button>
          ))}
          <button
            className="link"
            onClick={() => {
              update(defaults);
              step(0);
            }}
          >
            <RotateCcw size={16} /> Reset
          </button>
        </div>
        <section className="console">
          <div className="transport">
            <button
              className="btn compact"
              onClick={() => {
                if (m === horizon) step(0);
                play(!running);
              }}
            >
              {running ? <Pause size={17} /> : <Play size={17} />}
              {running ? "Pause" : m === horizon ? "Replay" : "Play"}
            </button>
            <b>{clock(m)}</b>
            <input
              aria-label="Rush minute"
              type="range"
              min="0"
              max={horizon}
              value={m}
              onChange={(e) => {
                play(false);
                step(+e.target.value);
              }}
            />
            <select
              aria-label="Playback speed"
              value={speed}
              onChange={(e) => setSpeed(+e.target.value)}
            >
              {[1, 5, 10].map((n) => (
                <option key={n} value={n}>
                  {n} min/s
                </option>
              ))}
            </select>
            <button
              onClick={() => {
                play(false);
                step(horizon);
              }}
            >
              End ↗
            </button>
          </div>
          <div className="instruments">
            <div>
              <div className="row between">
                <h3>People waiting</h3>
                <small>{frames[0].arrived} arrivals</small>
              </div>
              <Plot series={series} m={m} />
              {frames.map((f, i) => (
                <div key={i} className="lane">
                  <strong style={{ color: colors[i] }}>{policies[i]}</strong>
                  <div>
                    {Array.from({ length: Math.min(38, f.crowd) }, (_, n) => (
                      <i key={n} style={{ background: colors[i] }} />
                    ))}
                  </div>
                  <b>{f.crowd}</b>
                </div>
              ))}
            </div>
            <div>
              <h3>Inside QLess</h3>
              {frames[2].stats.map((s, i) => (
                <div className="kitchen" key={i}>
                  <div className="row between">
                    <b>{outlets[i].name}</b>
                    <span>{s.completed} served</span>
                  </div>
                  <small>
                    {s.active} cooking or queued · {s.backlog} overdue pts
                  </small>
                  <div className="row between">
                    <small>
                      Learned {+s.rate.toFixed(1)} / actual{" "}
                      {s.actual.toFixed(1)}
                    </small>
                    <b>{s.capacity} pts free</b>
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="dispatch">
            <b>Kitchen log</b>{" "}
            {m >= 30 && frames[2].stats[0].learning > 0
              ? "Campus Bites recalibrated after three busy intervals. "
              : ""}
            {m >= 15 && m < 35 && (cfg.staff || cfg.slow)
              ? "Campus Bites is short on capacity. The next two slots were cut by 40%. "
              : ""}
            {m >= 20 && cfg.stock
              ? "The special is sold out at Campus Bites. "
              : ""}
            {cfg.suggest ? frames[2].redirected + " switched shops. " : ""}
            {frames[2].completed} collected · {totalLost(frames[2])} unserved so
            far.
          </div>
        </section>
        <div id="customer">
          <Journey
            key={cfg.count + "-" + cfg.seed}
            cfg={cfg}
            records={records}
          />
        </div>
        <section className="labresults">
          <span className="label">Full run · simulated outcomes</span>
          <h2>
            {minutes(Math.abs(diff))} {diff >= 0 ? "less" : "more"} in line.
          </h2>
          <p>
            Median physical wait with QLess versus walk-in service. QLess served{" "}
            {results[2].completed} of {cfg.count}, compared with{" "}
            {results[0].completed} at the counter and {results[1].completed}{" "}
            with fixed slots.
          </p>
          <div className="matrix">
            <div>
              <b>Metric</b>
              {policies.map((n) => (
                <b key={n}>{n}</b>
              ))}
            </div>
            {measure.map(([name, fn]) => (
              <div key={name}>
                <span>{name}</span>
                {results.map((f, i) => (
                  <span key={i}>
                    {i === 0 && name === "Ready by deadline"
                      ? "No booking"
                      : fn(f)}
                  </span>
                ))}
              </div>
            ))}
          </div>
          <div className="tabs">
            <button
              className="btn dark"
              onClick={() =>
                save(
                  Array.from({ length: 5 }, (_, i) =>
                    compare({ ...cfg, seed: cfg.seed + i }).map(
                      (r) => r[horizon],
                    ),
                  ),
                )
              }
            >
              Compare 5 seeds
            </button>
            <a
              className="link"
              download="qless-rush.json"
              href={
                "data:application/json;charset=utf-8," +
                encodeURIComponent(
                  JSON.stringify(
                    { simulated: true, cfg, policies, results, batch },
                    null,
                    2,
                  ),
                )
              }
            >
              Download results ↓
            </a>
          </div>
          {!!batch.length && (
            <div className="matrix">
              <p>Median wait / orders collected</p>
              {batch.map((row, i) => (
                <div key={i}>
                  <b>Seed {cfg.seed + i}</b>
                  {row.map((f, j) => (
                    <span key={j}>
                      {minutes(f.median)} / {f.completed}
                    </span>
                  ))}
                </div>
              ))}
            </div>
          )}
          <details>
            <summary>How the simulation works</summary>
            <p>
              All three runs use identical arrival times, dish workloads, stock
              events, preparation speeds and one pickup desk per shop. The clock
              advances in 15-second steps. Walk-ins queue for a 45-second
              ordering and payment step (90 seconds with slow cash payments) and
              stay until collection. Both digital policies assume immediate
              simulated payment and arrival at the earlier of Ready and the
              promised deadline. Each handover takes 15 seconds, or 45 seconds
              with pickup delay. Physical wait excludes time spent elsewhere and
              is calculated for collected orders. Request-to-handover includes
              that time. No observed campus data is used.
            </p>
            <p>
              Arrivals span the first 50 minutes. The surge concentrates demand
              around 12:10. Delay and staffing each reduce Campus Bites
              throughput 35% from minute 15 to 35. The special sells out at
              minute 20. Customers tolerate 20–49 minutes to order or book a
              deadline. Fixed slots keep initial throughput without carry-over.
              QLess uses the checkout scheduler, its learning bounds and
              overload control. Optional switching picks the earliest feasible
              shop for willing customers buying equivalent dishes. Turn
              switching off to isolate scheduling. Error is mean absolute points
              per ten minutes sampled during busy minutes.
            </p>
          </details>
        </section>
        <section className="pain">
          <span className="label">From order to handover</span>
          <h2>Where the break goes.</h2>
          {[
            [
              UsersRound,
              "Long ordering lines",
              "Choose a shop and reserve a deadline from class.",
            ],
            [
              Clock4,
              "Payment bottlenecks",
              "Use a student wallet or visitor checkout before you arrive.",
            ],
            [
              ChefHat,
              "Unpredictable kitchen delays",
              "Weight the dishes, protect booked orders and carry unfinished work forward.",
            ],
            [
              ShoppingBag,
              "Sold out after waiting",
              "Check stock before paying and compare another shop that can prepare the cart.",
            ],
            [
              UsersRound,
              "Crowded pickup counters",
              "Watch the ready board, then scan a single-use QR.",
            ],
            [
              ShoppingBag,
              "Lost tickets and double claims",
              "Verify campus ID, replace a missing receipt and reject a second scan.",
            ],
          ].map(([Icon, title, body]) => {
            const Symbol = Icon as typeof ChefHat;
            return (
              <article key={String(title)}>
                <Symbol />
                <h3>{String(title)}</h3>
                <p>{String(body)}</p>
              </article>
            );
          })}
          {offline ? (
            <a href="#top" className="btn">
              Run another scenario ↑
            </a>
          ) : (
            <Link className="btn" to="/signin">
              Try the live kitchen <ArrowRight />
            </Link>
          )}
        </section>
      </div>
    </main>
  );
}
