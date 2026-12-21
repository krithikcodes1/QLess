import { Reports, Dish, Directory, Team, EntryCode } from "./Reports";
import { Learning, type Sample } from "./Capacity";
import { Editor } from "./Adjust";
import { AdminGovernancePanel } from "./ReadinessPages";
import { Adjust, Close } from "./Adjust";
import { useState, lazy, Suspense } from "react";
import { Link, useParams, Navigate } from "react-router-dom";
import { CameraOff, KeyRound, QrCode } from "lucide-react";
import type { MenuItem, Order, Shop } from "@qless/shared";
import {
  api,
  cache,
  time,
  money,
  useApp,
  useAction,
  useData,
  Logo,
  Empty,
  type Slot,
  type Line,
  type Receipt,
} from "./common";
import { Checkout, Items, Ticket } from "./Customer";
const Camera = lazy(() =>
  import("@yudiel/react-qr-scanner").then((m) => ({ default: m.Scanner })),
);
const scanConstraints: MediaTrackConstraints = {
  facingMode: { ideal: "environment" },
  width: { ideal: 1280 },
  height: { ideal: 720 },
};
export function Scan({
  read,
  orders,
  onCollect,
}: {
  read: (text: string) => void;
  orders?: Order[];
  onCollect?: (order: Order, pickupCode: string) => void;
}) {
  const [camera, on] = useState(false),
    [cameraError, setCameraError] = useState<string | null>(null),
    [tokenOrQr, setTokenOrQr] = useState(""),
    [pickupCode, setPickupCode] = useState(""),
    [manualError, setManualError] = useState<string | null>(null),
    { message } = useApp();

  function handleCameraError(err: unknown) {
    on(false);
    const e = err as { name?: string; message?: string } | undefined;
    const isDenied =
      e?.name === "NotAllowedError" ||
      e?.name === "PermissionDeniedError" ||
      /denied|permission/i.test(e?.message ?? "");
    const msg = isDenied
      ? "Camera permission denied. Allow camera access in browser settings or enter the pickup code manually below."
      : "Camera unavailable. Use manual pickup code entry below.";
    setCameraError(msg);
    message(msg);
  }

  function handleManualSubmit(e: React.FormEvent) {
    e.preventDefault();
    setManualError(null);
    const raw = tokenOrQr.trim();
    if (!raw) {
      setManualError("Enter an order token or paste QR contents.");
      return;
    }
    if (raw.startsWith("{")) {
      read(raw);
      setTokenOrQr("");
      setPickupCode("");
      return;
    }
    const code = pickupCode.trim();
    if (!code) {
      setManualError("Enter the student's pickup code or paste full QR contents.");
      return;
    }
    if (orders && onCollect) {
      const match = orders.find(
        (o) =>
          o.status === "READY" &&
          (o.token.toUpperCase() === raw.toUpperCase() || o._id === raw),
      );
      if (!match) {
        const msg = "No matching ready order for that token.";
        setManualError(msg);
        message(msg);
        return;
      }
      onCollect(match, code);
      setTokenOrQr("");
      setPickupCode("");
      return;
    }
    read(JSON.stringify({ id: raw, pickupCode: code }));
    setTokenOrQr("");
    setPickupCode("");
  }

  return (
    <div className="panel narrow" data-testid="pickup-scanner">
      <button
        type="button"
        className="btn dark row"
        style={{ gap: 8 }}
        data-testid="toggle-camera-button"
        onClick={() => {
          setCameraError(null);
          on(!camera);
        }}
      >
        <QrCode size={17} aria-hidden="true" />
        {camera ? "Close camera" : "Scan QR with camera"}
      </button>

      {cameraError && (
        <p
          role="alert"
          className="warning row"
          style={{ gap: 8, marginTop: 12 }}
          data-testid="camera-denied-alert"
        >
          <CameraOff size={16} aria-hidden="true" />
          <span>{cameraError}</span>
        </p>
      )}

      {camera && (
        <Suspense fallback="Starting camera…">
          <Camera
            constraints={scanConstraints}
            formats={["qr_code"]}
            sound={false}
            onError={handleCameraError}
            onScan={(values) => {
              on(false);
              read(values[0].rawValue);
            }}
          />
        </Suspense>
      )}

      <form
        onSubmit={handleManualSubmit}
        data-testid="manual-pickup-form"
        style={{ marginTop: 16 }}
      >
        <label>
          <span className="row" style={{ gap: 6 }}>
            <KeyRound size={14} aria-hidden="true" /> Manual token or QR contents
          </span>
          <input
            value={tokenOrQr}
            onChange={(e) => {
              setManualError(null);
              setTokenOrQr(e.target.value);
            }}
            placeholder="e.g. CB-042 or paste QR JSON"
            data-testid="manual-token-input"
            required
          />
        </label>
        <label>
          Manual pickup code
          <input
            value={pickupCode}
            onChange={(e) => {
              setManualError(null);
              setPickupCode(e.target.value);
            }}
            placeholder="6-digit pickup code (if not pasting QR JSON)"
            data-testid="manual-pickup-code-input"
          />
        </label>
        {manualError && (
          <p
            role="alert"
            style={{ color: "var(--red-text)" }}
            data-testid="manual-pickup-error"
          >
            {manualError}
          </p>
        )}
        <button
          type="submit"
          className="btn"
          data-testid="manual-collect-button"
        >
          Verify &amp; collect
        </button>
      </form>
    </div>
  );
}
const tabs = [
  "Kitchen queue",
  "QR collection",
  "Menu & stock",
  "Capacity controls",
  "Walk-in",
  "Reports",
];
export function Staff() {
  const { user, shops, message } = useApp(),
    { shopId: id } = useParams(),
    base = "/shops/" + id,
    s = shops.find((x) => x._id === id);
  const [fresh, replace] = useState<Receipt>();
  const [tab, go] = useState(0),
    [cart, change] = useState<Line[]>([]);
  const { run, busy } = useAction();
  const owner =
    user?.role === "admin" ||
    user?.shops.some((x) => x._id === id && x.role === "owner");
  const { data: q, error } = useData<{ orders: Order[]; menu: MenuItem[] }>(
    base + "/queue",
    10000,
  );
  const slots = useData<Slot[]>(base + "/slots", 15000).data;
  const report = useData<{
    shop: Shop;
    learning: Sample[];
    orders: number;
    salesPaise: number;
    meanReadyMs: number | null;
    audit: { at: number; action: string }[];
  }>(owner ? base + "/dashboard" : "", 20000).data;
  function mutate(path: string, body: unknown, method = "PATCH") {
    return run(async () => {
      await api(base + path, body, method);
      await cache.invalidateQueries();
      message("Saved");
    });
  }
  if (fresh)
    return (
      <div className="panel narrow">
        <Ticket o={fresh} />
        <p>Replacement issued. Previous codes are invalid.</p>
        <button className="btn" onClick={() => window.print()}>
          Print replacement
        </button>{" "}
        <button className="link" onClick={() => replace(undefined)}>
          Done
        </button>
      </div>
    );
  if (error) return <Empty text={error.message} />;
  if (!q) return <p>Opening kitchen…</p>;
  return (
    <>
      <span className="label">Kitchen · {s?.paused ? "Paused" : "Live"}</span>
      <div className="row between shopheading">
        <h2>{s?.name}</h2>
        <Link to={"/board/" + id} className="link" target="_blank">
          Open token board ↗
        </Link>
      </div>
      <div className="tabs">
        {tabs.slice(0, owner ? 6 : 5).map((t, i) => (
          <button
            className={"choice " + (tab === i ? "selected" : "")}
            key={t}
            onClick={() => go(i)}
          >
            {t}
          </button>
        ))}
      </div>
      {slots
        ?.filter((t) => t.excess > 0)
        .map((t) => (
          <p className="warning" key={t.deadline} role="alert">
            {time(t.deadline)} · {t.excess} points over capacity. Bookings
            protected, new orders blocked for this slot.
          </p>
        ))}
      {tab === 0 && slots?.length !== 0 && (
        <div className="loadstrip">
          <button onClick={() => go(3)}>
            Upcoming workload <small>View controls ↗</small>
          </button>
          {slots?.slice(0, 3).map((t) => (
            <div key={t.deadline}>
              <b>{time(t.deadline)}</b>
              <progress max={t.effective || 1} value={t.used + t.reserved} />
              <small>
                {t.used + t.reserved} / {t.effective} points
                {t.carry ? " · " + t.carry + " late" : ""}
              </small>
            </div>
          ))}
        </div>
      )}
      {tab === 0 && (
        <div className="columns">
          {["ACCEPTED", "PREPARING", "READY"].map((state, i) => {
            const list = q.orders.filter((o) => o.status === state);
            return (
              <div key={state}>
                <h3>
                  {state.toLowerCase()} · {list.length}
                </h3>
                {!list.length && <p>No orders</p>}
                {list.map((o) => (
                  <div className="panel" key={o._id}>
                    <div className="row between">
                      <h3>{o.token}</h3>
                      <b className={o.deadline < Date.now() ? "warn" : ""}>
                        {time(o.deadline)}
                      </b>
                    </div>
                    {o.items.map((m) => (
                      <p key={m.itemId}>
                        {m.quantity} × {m.name}{" "}
                        {m.done ? " · " + m.done + " prepared" : ""}{" "}
                        {!q.menu.find((food) => food._id === m.itemId)
                          ?.available && <b className="warn"> · Check stock</b>}
                      </p>
                    ))}
                    <button
                      className="btn wide"
                      disabled={busy}
                      onClick={() =>
                        i === 2
                          ? go(1)
                          : mutate("/orders/" + o._id, {
                              status: i ? "READY" : "PREPARING",
                            })
                      }
                    >
                      {["Start preparing", "Mark ready", "Scan to collect"][i]}
                    </button>
                    <div className="row between">
                      {i < 2 && <Adjust order={o} />}
                      {!o.customerId.startsWith("guest:") && (
                        <Editor
                          button="Replace QR"
                          title={"Replace " + o.token + "?"}
                          submit="Invalidate old QR and replace"
                          save={async (f) =>
                            replace(
                              await api<Receipt>(
                                base + "/orders/" + o._id + "/reissue",
                                {
                                  email: f.get("email"),
                                  reason: f.get("reason"),
                                  checked: f.has("checked"),
                                },
                              ),
                            )
                          }
                        >
                          <label>
                            Email or register no on campus ID
                            <input name="email" type="text" required />
                          </label>
                          <label>
                            Reason
                            <input name="reason" minLength={3} required />
                          </label>
                          <label>
                            <input type="checkbox" name="checked" required /> I
                            checked the student's campus ID in person.
                          </label>
                        </Editor>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      )}
      {tab === 1 && (
        <Scan
          orders={q.orders}
          onCollect={(order, pickupCode) =>
            mutate("/orders/" + order._id, { status: "COLLECTED", pickupCode })
          }
          read={(text) => {
            try {
              const { id, pickupCode } = JSON.parse(text);
              if (!q.orders.some((o) => o._id === id && o.status === "READY"))
                return message("No matching ready order");
              mutate("/orders/" + id, { status: "COLLECTED", pickupCode });
            } catch {
              message("Invalid pickup QR");
            }
          }}
        />
      )}
      {tab === 2 && (
        <>
          {q.menu.map((m) => (
            <div className="row foodline" key={m._id}>
              <b className="grow">{m.name}</b>
              <span>{money(m.pricePaise)}</span>
              {owner && <Dish base={base} m={m} />}
              <button
                disabled={m.archived}
                className={"choice " + (m.available ? "selected" : "")}
                onClick={() =>
                  mutate("/menu/" + m._id, { available: !m.available })
                }
              >
                {m.archived
                  ? "Archived"
                  : m.available
                    ? "Available"
                    : "Sold out"}
              </button>
            </div>
          ))}
          {owner && <Dish base={base} />}
          <EntryCode path={base} />
        </>
      )}
      {tab === 3 && (
        <>
          <div className="tabs">
            <button
              className="btn dark"
              onClick={() =>
                mutate("/capacity", { action: "pause", paused: !s?.paused })
              }
            >
              {s?.paused ? "Resume" : "Pause"} orders
            </button>
            <button
              className="btn"
              onClick={() => mutate("/capacity", { action: "behind" })}
            >
              Kitchen behind · −40% next 2 slots
            </button>
            <button
              className="link"
              onClick={() =>
                mutate("/capacity", { action: "behind", percent: 0 })
              }
            >
              Clear reduction
            </button>
          </div>
          <Editor
            button="Custom reduction"
            title="Temporary workload reduction"
            save={async (f) => {
              await api(
                base + "/capacity",
                {
                  action: "behind",
                  slots: Number(f.get("slots")),
                  percent: Number(f.get("percent")),
                },
                "PATCH",
              );
            }}
          >
            <label>
              Reduce capacity by (%)
              <input
                required
                min="0"
                max="100"
                type="number"
                defaultValue={40}
                name="percent"
              />
            </label>
            <label>
              Upcoming deadlines
              <select name="slots">
                <option>2</option>
                <option>3</option>
              </select>
            </label>
          </Editor>
          {owner && <Close base={base} orders={q.orders} />}
          {slots?.map((t) => (
            <div key={t.deadline} className="row foodline">
              <b>{time(t.deadline)}</b>
              <div className="grow">
                <small>
                  {t.used} booked · {t.reserved} held · {t.carry} late ·{" "}
                  {t.remaining} available
                </small>
                <progress value={t.used + t.reserved} max={t.effective || 1} />
              </div>
              <Editor
                style="choice"
                button="Boost"
                title={"Increase until " + time(t.deadline)}
                save={async (f) => {
                  await api(
                    base + "/capacity",
                    {
                      action: "boost",
                      deadline: t.deadline,
                      points: Number(f.get("points")),
                    },
                    "PATCH",
                  );
                }}
              >
                <label>
                  Additional points (0 to clear)
                  <input
                    type="number"
                    min="0"
                    name="points"
                    defaultValue="5"
                    required
                  />
                </label>
              </Editor>
            </div>
          ))}
        </>
      )}
      {tab === 4 && (
        <>
          <Items menu={q.menu} cart={cart} change={change} />
          <Checkout cart={cart} change={change} walkin />
        </>
      )}
      {tab === 5 && report && (
        <>
          <h3>
            Today · {report.orders} orders · {money(report.salesPaise)}
          </h3>
          <p>
            Estimated throughput {report.shop.throughput.toFixed(1)} pts per 10
            minutes · Average time to Ready{" "}
            {report.meanReadyMs
              ? Math.round(report.meanReadyMs / 60000) + " min"
              : "—"}
          </p>
          <Team base={base} />
          <Reports base={base} />
          <Learning s={report.shop} learning={report.learning} menu={q.menu} />
          <h3>Activity</h3>
          {report.audit.map((e, i) => (
            <p key={i}>
              {time(e.at)} · {e.action}
            </p>
          ))}
        </>
      )}
    </>
  );
}
export function Board() {
  const { shopId } = useParams(),
    board = useData<{ name: string; tokens: string[] }>(
      "/shops/" + shopId + "/board",
      10000,
    );
  return (
    <div className="inverse board">
      <Logo />
      <h2>{board.data?.name}</h2>
      <h3>Ready for pickup</h3>
      {board.data?.tokens.length ? (
        board.data.tokens.map((t) => <strong key={t}>{t}</strong>)
      ) : (
        <p>Waiting for ready orders</p>
      )}
    </div>
  );
}
export function Counter() {
  const [start, begin] = useState(0),
    [wait, setWait] = useState("");
  const [qr, set] = useState(""),
    { message, user } = useApp(),
    { data, refetch } = useData<{
      last?: { expected: number; counted: number; difference: number };
      total: number;
      entries: { at: number; delta: number }[];
    }>("/counter/today");
  if (user?.role !== "counter") return <Navigate to="/signin" />;
  return (
    <>
      <h2>Top-up counter.</h2>
      <div className="two">
        <div>
          <Scan
            read={(value) => {
              set(value);
              begin(Date.now());
            }}
          />
          {qr && (
            <>
              <p>Student QR …{qr.slice(-6)}</p>
              <label>
                Reported time in line (seconds, optional)
                <input
                  type="number"
                  min={0}
                  value={wait}
                  onChange={(e) => setWait(e.target.value)}
                />
              </label>
              <div className="tabs">
                {[100, 200, 500].map((n) => (
                  <Editor
                    key={n}
                    button={"₹" + n}
                    style="btn"
                    title={"Confirm ₹" + n + " deposit"}
                    submit="Credit wallet"
                    save={async (_, key) => {
                      await api(
                        "/counter/topup",
                        {
                          studentQr: qr,
                          amountPaise: n * 100,
                          handlingMs: Date.now() - start,
                          waitMs: wait ? Math.round(+wait * 1000) : undefined,
                        },
                        "POST",
                        key,
                      );
                      await refetch();
                      set("");
                      setWait("");
                      message("Deposit recorded");
                    }}
                  >
                    <p>
                      Verify the cash received and student QR ending{" "}
                      {qr.slice(-6)} before crediting the wallet.
                    </p>
                  </Editor>
                ))}
              </div>
            </>
          )}
        </div>
        <div>
          <h3>Today · {money(data?.total ?? 0)}</h3>
          <Editor
            button="Reconcile cash"
            title="Count the cash drawer"
            submit="Record count"
            save={async (f, key) => {
              await api(
                "/counter/count",
                { counted: Math.round(Number(f.get("cash")) * 100) },
                "POST",
                key,
              );
            }}
          >
            <label>
              Cash counted in rupees
              <input name="cash" type="number" min="0" step="0.01" required />
            </label>
          </Editor>
          {data?.last && (
            <p>
              Last count · {money(data.last.counted)} counted ·{" "}
              {money(data.last.expected)} expected ·{" "}
              {money(data.last.difference)} difference
            </p>
          )}
          {data?.entries.map((e, i) => (
            <p key={i}>
              {time(e.at)} · {money(e.delta)}
            </p>
          ))}
        </div>
      </div>
    </>
  );
}
export function Admin() {
  const { user, shops, message } = useApp(),
    { run, busy } = useAction();
  const { data } = useData<{
    sales: { _id: string; salesPaise: number; orders: number }[];
    funds: { _id: string; paise: number }[];
  }>("/admin/dashboard", 10000);
  if (user?.role !== "admin") return <Navigate to="/signin" />;
  return (
    <>
      <h2>Campus overview.</h2>
      <Link to="/rush" className="btn dark">
        Lunch rush simulation ↗
      </Link>
      <Directory />
      <Reports />
      <EntryCode path="/shops" />
      <h3>Today’s wallet activity</h3>
      <div className="tabs">
        {data?.funds.map((f) => (
          <span className="pill" key={f._id}>
            {f._id} · {money(f.paise)}
          </span>
        ))}
      </div>
      {shops.map((s) => {
        const sale = data?.sales.find((x) => x._id === s._id);
        return (
          <Link className="role" key={s._id} to={"/staff/" + s._id}>
            {s.name}
            <span>
              {sale?.orders ?? 0} orders · {money(sale?.salesPaise ?? 0)} ↗
            </span>
          </Link>
        );
      })}
      <details>
        <summary>Onboard a shop</summary>
        <p>The shop opens after the invited owner accepts in Profile.</p>
        <form
          className="narrow"
          onSubmit={(e) => {
            e.preventDefault();
            const fields = Object.fromEntries(new FormData(e.currentTarget));
            run(async () => {
              await api(
                "/shops",
                Object.fromEntries(
                  Object.entries(fields).map(([k, v]) => [
                    k,
                    ["name", "ownerEmail", "code"].includes(k) ? v : Number(v),
                  ]),
                ),
              );
              await cache.invalidateQueries();
              message("Owner invitation sent. Manage it in Profile.");
            });
          }}
        >
          {Object.entries({
            name: "",
            ownerEmail: "",
            code: "",
            openMinute: 480,
            closeMinute: 1080,
            staffCount: 4,
            ordersPerSlot: 12,
            averageBasketWeight: 4,
            minThroughput: 5,
            maxThroughput: 150,
          }).map(([key, v]) => (
            <label key={key}>
              {key.replace(/([A-Z])/g, " $1")}
              <input
                name={key}
                required
                defaultValue={v}
                type={typeof v === "number" ? "number" : "text"}
              />
            </label>
          ))}
          <button className="btn" disabled={busy}>
            Invite owner
          </button>
        </form>
      </details>
      <AdminGovernancePanel />
    </>
  );
}
