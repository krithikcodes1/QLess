import { useState } from "react";
import {
  demand,
  outlets,
  policies,
  type Scenario,
  type VisitResult,
} from "@qless/shared";
import { ArrowRight, Clock4 } from "lucide-react";
const clock = (n: number) =>
  [12 + Math.floor(n / 240), Math.floor(n / 4) % 60, (n % 4) * 15]
    .map((x) => String(x).padStart(2, "0"))
    .join(":");
const duration = (t: number) => Math.floor(t / 4) + "m " + (t % 4) * 15 + "s";
export function Journey({
  cfg,
  records,
}: {
  cfg: Scenario;
  records: Map<number, VisitResult>[];
}) {
  const [id, select] = useState<number>();
  const customers = demand(cfg);
  const selected =
    customers.find((p) => p.id === id) ??
    customers.find((p) => p.shop === 0 && p.at >= 56) ??
    customers[0];
  const stages = records.map((r) => r.get(selected.id)!);
  const end = (j: VisitResult) => Math.min(j.served ?? j.left ?? 600, 600);
  const span = Math.max(1, ...stages.map((j) => end(j) - j.at));
  return (
    <section className="journey">
      <div className="row between">
        <div>
          <span className="label">Individual replay · full run</span>
          <h2>Follow one customer.</h2>
        </div>
        <label>
          Choose an arrival
          <select
            aria-label="Choose an arrival"
            value={selected.id}
            onChange={(e) => select(Number(e.target.value))}
          >
            {customers.map((p) => (
              <option key={p.id} value={p.id}>
                #{p.id + 1} · {clock(p.at)} · {outlets[p.shop].code}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p>
        {clock(selected.at)} · {outlets[selected.shop].name} ·{" "}
        {selected.special ? "Daily special" : "Regular meal"} ·{" "}
        {selected.weight} prep points · {selected.patience} min patience
      </p>
      <div className="journeys">
        {stages.map((j, i) => {
          const off = (j.arrival ?? end(j)) - j.at,
            physical = Math.max(0, end(j) - (j.arrival ?? end(j)));
          const events: [number | undefined, string][] = [
            [
              j.at,
              i
                ? "Checks live stock and pickup times"
                : "Joins the line to order and pay",
            ],
            [
              j.paid,
              i ? "Pays online · " + (j.token ?? "") : "Pays at the counter",
            ],
            [
              j.ready,
              i ? "Gets the ready notification" : "Staff call out the order",
            ],
            [i ? j.arrival : undefined, "Arrives at pickup"],
            [j.served, i ? "QR verified and meal collected" : "Collects meal"],
            [j.left, j.reason ?? "Leaves"],
          ];
          return (
            <article key={i}>
              <div className="row between">
                <h3>{policies[i]}</h3>
                <b>{outlets[j.shop].code}</b>
              </div>
              <strong>{duration(physical)}</strong> at the counter
              <div className="timebar" aria-hidden="true">
                <i style={{ width: (off / span) * 100 + "%" }} />
                <i style={{ width: (physical / span) * 100 + "%" }} />
              </div>
              <small>
                {duration(off)} away · {duration(end(j) - j.at)} total
              </small>
              <ol>
                {events
                  .filter(([t]) => t !== undefined && t <= 600)
                  .sort((a, b) => a[0]! - b[0]!)
                  .map(([t, v]) => (
                    <li key={v}>
                      <time>{clock(t!)}</time>
                      {v}
                    </li>
                  ))}
              </ol>
              <div className="outcome">
                {j.reason ??
                  (j.served && j.served <= 600
                    ? j.deadline
                      ? "Booked by " +
                        clock(j.deadline) +
                        " · " +
                        (j.ready! <= j.deadline ? "on time" : "late")
                      : "Collected without a booking"
                    : "Still waiting at the end")}
              </div>
            </article>
          );
        })}
      </div>
      <p className="row">
        <Clock4 size={17} /> Orange shows time at the canteen. Lavender shows
        time available elsewhere. A shorter wait can still mean a later meal.
      </p>
      <details>
        <summary>Try a pickup exception</summary>
        <Handover key={selected.id} ticket={stages[2]} />
      </details>
    </section>
  );
}
function Handover({ ticket }: { ticket: VisitResult }) {
  const [lost, lose] = useState(false),
    [reissued, replace] = useState(false),
    [collected, finish] = useState(false),
    [text, note] = useState("");
  if (!ticket.served || ticket.served > 600)
    return (
      <p>
        Choose a customer who collected a QLess order to try the pickup checks.
      </p>
    );
  function scan(old: boolean) {
    if (collected)
      return note("Already collected. A second handover is blocked.");
    if (old && reissued)
      return note(
        "Old QR refused. Only the replacement can collect this order.",
      );
    finish(true);
    note("One meal handed over. Try scanning again.");
  }
  return (
    <div>
      <p>
        Rehearse a lost ticket for {ticket.token}. A paper slip can be copied or
        misplaced. QLess checks a private credential for each handover. This
        practice run leaves the simulation results unchanged.
      </p>
      <div className="tabs">
        <button
          className="choice"
          disabled={collected}
          onClick={() => note("A public token alone cannot collect a meal.")}
        >
          Show token only
        </button>
        <button
          className="choice"
          disabled={lost || collected}
          onClick={() => {
            lose(true);
            note("The receipt is missing. Check campus ID before reissuing.");
          }}
        >
          Lose receipt
        </button>
        {lost && !reissued && (
          <button
            className="choice"
            onClick={() => {
              replace(true);
              note("Replacement logged. The original QR is invalid.");
            }}
          >
            Verify ID and replace
          </button>
        )}
        {(!lost || reissued) && (
          <button className="choice" onClick={() => scan(true)}>
            Scan original QR
          </button>
        )}
        {reissued && (
          <button className="choice" onClick={() => scan(false)}>
            Scan replacement QR <ArrowRight size={14} />
          </button>
        )}
        <button
          className="link"
          onClick={() => {
            finish(false);
            replace(false);
            lose(false);
            note("");
          }}
        >
          Start over
        </button>
      </div>
      <p role="status">{text}</p>
    </div>
  );
}
