import { clockLabel } from "./Capacity";
import { useState, useEffect, useRef } from "react";
import {
  Link,
  useParams,
  useNavigate,
  useSearchParams,
  Navigate,
} from "react-router-dom";
import { useQueries, useQuery } from "@tanstack/react-query";
import { type MenuItem, dishes } from "@qless/shared";
import {
  Search,
  MapPin,
  ArrowRight,
  ArrowLeft,
  Check,
  Copy,
  Clock3,
  Plus,
  ShoppingBag,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import {
  api,
  cache,
  time,
  money,
  useApp,
  useData,
  useAction,
  Empty,
  Photo,
  foodIndex,
  Quantity,
  type Receipt,
  type Slot,
  type Line,
  type Wallet,
} from "./common";
const closed = ["EXPIRED", "COLLECTED", "CANCELLED_BY_STAFF"];
const label = (s: string) => s.toLowerCase().replaceAll("_", " ");
const menuPath = (id: string) => "/shops/" + id + "/menu?all=true";
const lines = (cart: Line[]) =>
  cart.map(({ _id, pricePaise, quantity }) => ({
    itemId: _id,
    pricePaise,
    quantity,
  }));
export function Discover({ home = false }) {
  const [params, change] = useSearchParams(),
    q = params.get("q") ?? "",
    [sort, by] = useState("Featured"),
    [chip, setChip] = useState<"all" | "fast" | "budget" | "capacity">("all");
  const { shops, user } = useApp();
  const menus = useQueries({
    queries: shops.map((s) => ({
      queryKey: [menuPath(s._id)],
      queryFn: () => api<MenuItem[]>(menuPath(s._id)),
    })),
  });
  const slots = useQueries({
    queries: shops.map((s) => ({
      queryKey: ["/shops/" + s._id + "/slots"],
      queryFn: () => api<Slot[]>("/shops/" + s._id + "/slots"),
      refetchInterval: 30000,
    })),
  });
  const wallet = useData<Wallet>(home ? "/wallet" : "").data;
  const order = useData<Receipt[]>(home ? "/orders" : "").data?.find(
    (o) => !closed.includes(o.status),
  );
  const minuteNow = Math.floor((Date.now() / 60000 + 330) % 1440);
  const campus = useData<{ name: string }>("/campus").data;
  const popularity =
    useData<{ _id: string; sold: number }[]>(home ? "/popular" : "", 30000)
      .data ?? [];
  const results = shops
    .map((s, i) => {
      const items = menus[i]?.data ?? [],
        matches = items.filter((m) =>
          (s.name + " " + m.name + " " + m.category)
            .toLowerCase()
            .includes(q.toLowerCase().trim()),
        );
      const available = matches.filter((m) => m.available);
      const price = Math.min(...available.map((m) => m.pricePaise));
      const times =
        slots[i]?.data?.filter((t) =>
          available.some((m) => t.remaining >= m.prepWeight),
        ) ?? [];
      const avg = Math.ceil(
        items.reduce((sum, m) => sum + m.prepWeight, 0) / (items.length || 1),
      );
      return {
        s,
        items,
        matches,
        price,
        load: slots[i]?.data?.[0],
        avg,
        times,
        first: times[0]?.deadline ?? Infinity,
      };
    })
    .filter((x) => !q || x.matches.length)
    .filter((x) => {
      if (chip === "budget") return x.price <= 10000;
      if (chip === "fast") return x.times.length > 0 && x.first < Infinity;
      if (chip === "capacity") return (x.load?.remaining ?? 0) > 0;
      return true;
    })
    .sort((a, b) =>
      chip === "fast" || sort === "Earliest pickup"
        ? a.first - b.first
        : chip === "budget" || sort === "Lowest price"
          ? a.price - b.price
          : chip === "capacity"
            ? (b.load?.remaining ?? 0) - (a.load?.remaining ?? 0)
            : 0,
    );
  const openCount = results.filter((x) => !x.s.paused).length;
  const totalFreePts = results.reduce((sum, x) => sum + (x.load?.remaining ?? 0), 0);
  const earliestOverall = [...results]
    .filter((x) => x.first < Infinity)
    .sort((a, b) => a.first - b.first)[0];
  const popular = popularity
    .flatMap((p) =>
      results.flatMap((x) =>
        x.items.filter((i) => i._id === p._id && i.available),
      ),
    )
    .slice(0, 6);
  return (
    <>
      <div
        style={{
          background: "#FF3D14",
          border: "2px solid #111111",
          borderRadius: 24,
          padding: "clamp(20px, 3vw, 34px)",
          boxShadow: "6px 6px 0 #111111",
          marginBottom: 24,
        }}
      >
        <div className="row between" style={{ flexWrap: "wrap", gap: 12 }}>
          <span
            className="label"
            style={{
              background: "#FFD426",
              color: "#111111",
              padding: "6px 14px",
              borderRadius: 999,
              border: "1.5px solid #111111",
            }}
          >
            <MapPin size={14} /> {campus?.name ?? "Main campus"}
          </span>
          {wallet && (
            <Link
              className="pill"
              to="/wallet"
              style={{
                background: "#111111",
                color: "#FFD426",
                border: "1.5px solid #111111",
                fontFamily: "var(--mono)",
              }}
            >
              Wallet · {money(wallet.balancePaise)}
            </Link>
          )}
        </div>
        <h2 style={{ color: "#111111", margin: "16px 0 18px" }}>
          {home ? "Hello, " + user?.email.split("@")[0] + "." : "Campus "}
          {!home && (
            <span
              style={{
                background: "#FFD426",
                padding: "0 12px",
                borderRadius: 10,
                border: "2px solid #111111",
                display: "inline-block",
              }}
            >
              Kitchens.
            </span>
          )}
        </h2>
        <div className="pulse-bar" aria-label="Live campus kitchen pulse" style={{ margin: 0 }}>
          <div
            className="pulse-card"
            style={{
              background: "#107442",
              color: "#F8F4EC",
              border: "2px solid #111111",
              boxShadow: "4px 4px 0 #111111",
            }}
          >
            <span
              className="row"
              style={{
                gap: 8,
                fontSize: 12,
                fontWeight: 700,
                textTransform: "uppercase",
                color: "#FFD426",
                fontFamily: "var(--mono)",
              }}
            >
              <i className="live-dot" style={{ background: "#FFD426" }} /> Live Kitchens
            </span>
            <b>
              {openCount} / {shops.length} Open
            </b>
          </div>
          <div
            className="pulse-card"
            style={{
              background: "#FFD426",
              color: "#111111",
              border: "2px solid #111111",
              boxShadow: "4px 4px 0 #111111",
            }}
          >
            <span
              style={{
                fontSize: 12,
                fontWeight: 700,
                textTransform: "uppercase",
                color: "#111111",
                fontFamily: "var(--mono)",
              }}
            >
              Earliest Pickup
            </span>
            <b>
              {earliestOverall ? (
                <Link to={"/shops/" + earliestOverall.s._id}>
                  {time(earliestOverall.first)} · {earliestOverall.s.name} →
                </Link>
              ) : (
                "—"
              )}
            </b>
          </div>
          <div
            className="pulse-card"
            style={{
              background: "#111111",
              color: "#F8F4EC",
              border: "2px solid #111111",
              boxShadow: "4px 4px 0 #F8F4EC",
            }}
          >
            <span
              style={{
                fontSize: 12,
                fontWeight: 700,
                textTransform: "uppercase",
                color: "#FFD426",
                fontFamily: "var(--mono)",
              }}
            >
              Free Capacity Now
            </span>
            <b>{totalFreePts} pts</b>
          </div>
        </div>
      </div>
      <div className="filter-chips" role="group" aria-label="Quick filters">
        {(
          [
            ["all", "All Shops"],
            ["fast", "⚡ Fastest Pickup"],
            ["budget", "₹ Under ₹100"],
            ["capacity", "🔥 Most Capacity"],
          ] as const
        ).map(([id, text]) => (
          <button
            key={id}
            type="button"
            className={"chip " + (chip === id ? "active" : "")}
            onClick={() => setChip(id)}
          >
            {text}
          </button>
        ))}
      </div>
      {order && <OrderRow o={order} />}
      <div className="row search">
        <label className="row grow">
          <Search />
          <input
            value={q}
            type="search"
            placeholder="Search food or shops"
            onChange={(e) =>
              change(e.target.value ? { q: e.target.value } : {}, {
                replace: true,
              })
            }
          />
        </label>
        <select
          value={sort}
          aria-label="Sort shops"
          onChange={(e) => by(e.target.value)}
        >
          {["Featured", "Earliest pickup", "Lowest price"].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </div>
      {home && <h3>Featured campus shops</h3>}
      <div className="shopgrid">
        {results.map(({ s, items, matches, times, price, avg, load }) => (
          <Link className="shop" key={s._id} to={"/shops/" + s._id}>
            <div className="cover">
              <Photo
                index={foodIndex(matches[0]?.name)}
                image={matches[0]?.image}
              />
            </div>
            <div className="row between">
              <h3>{s.name}</h3>
              <span className={times.length ? "good" : ""}>
                {s.paused
                  ? "Paused"
                  : minuteNow < s.openMinute || minuteNow >= s.closeMinute
                    ? "Closed"
                    : times.length
                      ? "Open"
                      : "No slots"}
              </span>
            </div>
            <small>
              {[...new Set(items.map((m) => m.category))].join(" · ")}
            </small>
            {q &&
              matches.map((m) => (
                <div className="row between foodline" key={m._id}>
                  {m.name}
                  <b>{m.available ? money(m.pricePaise) : "Sold out"}</b>
                </div>
              ))}
            <p>
              {isFinite(price) && "From " + money(price) + " · "}~{avg} min prep
              per item
            </p>
            <small>
              {clockLabel(s.openMinute)} – {clockLabel(s.closeMinute)} IST
            </small>
            {load && (
              <div className="util">
                <small>
                  Next slot ·{" "}
                  {Math.round(
                    ((load.used + load.reserved + load.carry) /
                      Math.max(1, load.effective + load.carry)) *
                      100,
                  )}
                  % load
                </small>
                <progress
                  max={load.effective + load.carry || 1}
                  value={load.used + load.reserved + load.carry}
                />
              </div>
            )}
            <div className="row times">
              <Clock3 size={16} />
              {times.slice(0, 2).map((t) => (
                <span key={t.deadline}>{time(t.deadline)}</span>
              ))}
              {!times.length && "Pickup unavailable"}
            </div>
          </Link>
        ))}
      </div>
      {!results.length && (
        <Empty
          text={q ? "No matching dishes or shops." : "Loading campus shops…"}
          link={false}
        />
      )}
      {home && !q && (
        <>
          <h3>{popular.length ? "Popular this week" : "Try these dishes"}</h3>
          <div className="shopgrid">
            {(popular.length
              ? popular
              : results.flatMap((s) =>
                  s.items.filter((i) => i.available).slice(0, 1),
                )
            ).map((m) => (
              <Link
                className="foodline row"
                key={m._id}
                to={"/shops/" + m.shopId}
              >
                <Photo index={foodIndex(m.name)} image={m.image} />
                <b>{m.name}</b>
                {money(m.pricePaise)}
              </Link>
            ))}
          </div>
        </>
      )}
    </>
  );
}
export function Items({
  menu,
  cart,
  change,
}: {
  menu: MenuItem[];
  cart: Line[];
  change: (c: Line[]) => void;
}) {
  return (
    <div className="items">
      {menu.map((m) => {
        const n = foodIndex(m.name),
          qty = cart.find((l) => l._id === m._id)?.quantity ?? 0;
        function set(quantity: number) {
          if (
            cart.length &&
            cart[0].shopId !== m.shopId &&
            !confirm(
              "Start a new cart? This will remove the items from the other shop.",
            )
          )
            return;
          change([
            ...cart.filter((l) => l.shopId === m.shopId && l._id !== m._id),
            ...(quantity ? [{ ...m, quantity }] : []),
          ]);
        }
        return (
          <article key={m._id} className="menuitem">
            <Photo index={n} image={m.image} />
            <div className="grow">
              <small>
                {m.category} · {m.prepWeight} prep pts
              </small>
              <h3>{m.name}</h3>
              <p>{m.description || dishes[n]?.[2] || m.category}</p>
              <div className="row between">
                <b>{money(m.pricePaise)}</b>
                {!m.available ? (
                  <span>Sold out</span>
                ) : qty ? (
                  <Quantity value={qty} change={set} />
                ) : (
                  <button className="btn compact" onClick={() => set(1)}>
                    Add <Plus size={15} />
                  </button>
                )}
              </div>
            </div>
          </article>
        );
      })}
    </div>
  );
}
export function MenuPage() {
  const { shopId = "" } = useParams(),
    { cart, setCart, shops } = useApp();
  const s = shops.find((x) => x._id === shopId),
    menu = useData<MenuItem[]>(menuPath(shopId));
  return (
    <>
      <Link className="row" to="/shops">
        <ArrowLeft size={17} />
        All shops
      </Link>
      <h2>{s?.name}</h2>
      {s?.paused && <p>Ordering paused</p>}
      <Items menu={menu.data ?? []} cart={cart} change={setCart} />
      {cart.length > 0 && (
        <Link className="btn dark floating" to="/cart">
          <ShoppingBag size={19} />
          View cart ·{" "}
          {money(cart.reduce((sum, l) => sum + l.pricePaise * l.quantity, 0))}
          <ArrowRight />
        </Link>
      )}
    </>
  );
}
export function Cart() {
  const { cart, setCart } = useApp();
  return cart.length ? (
    <Checkout cart={cart} change={setCart} />
  ) : (
    <Empty text="Your cart is empty." />
  );
}
export function Checkout({
  cart,
  change,
  walkin = false,
}: {
  cart: Line[];
  change: (c: Line[]) => void;
  walkin?: boolean;
}) {
  const pad = useRef<HTMLDialogElement>(null);
  const { user, shops, online, demo, simulator } = useApp(),
    nav = useNavigate();
  const { run, busy } = useAction(),
    [pin, setPin] = useState(""),
    [email, address] = useState(""),
    [deadline, pick] = useState(0),
    [ticket, print] = useState<Receipt>();
  const id = cart[0]?.shopId,
    base = "/shops/" + id,
    total = cart.reduce((sum, l) => sum + l.pricePaise * l.quantity, 0);
  const { data: wallet } = useData<Wallet>(user && !walkin ? "/wallet" : "");
  const { data: menu, refetch } = useData<MenuItem[]>(id ? menuPath(id) : "");
  const shop = shops.find((s) => s._id === id);
  const items = lines(cart),
    guest = !user && !walkin;
  const updated = cart.map((l) => menu?.find((i) => i._id === l._id));
  const changed =
    !!menu &&
    updated.some(
      (m, i) => m?.pricePaise !== cart[i].pricePaise || !m.available,
    );
  const quote = useQuery({
    queryKey: [base + "/quote", items],
    queryFn: () =>
      api<{
        available: Slot[];
        alternatives: {
          items: Line[];
          shop: string;
          deadline: number;
          total: number;
        }[];
      }>(base + "/quote", { items }),
    enabled: !!id && !changed,
    refetchInterval: 15000,
  });
  const slots = quote.data?.available ?? [],
    valid = slots.some((t) => t.deadline === deadline);
  const [key, reset] = useState(() => crypto.randomUUID());
  useEffect(() => {
    reset(crypto.randomUUID());
  }, [cart, deadline, email]);
  function submit() {
    run(async () => {
      try {
        const body = { items, deadline };
        if (guest) {
          const i = await api<{ intentId: string; trackingKey: string }>(
            base + "/guest",
            body,
            "POST",
            key,
          );
          const url = "/guest/" + i.intentId + "#" + i.trackingKey;
          localStorage.lastGuest = url;
          change([]);
          nav(url);
        } else {
          const o = await api<Receipt>(
            base + (walkin ? "/walkin" : "/orders"),
            {
              ...body,
              pin,
              ...(walkin ? { email: email.trim() } : {}),
            },
            "POST",
            key,
          );
          setPin("");
          change([]);
          cache.invalidateQueries();
          if (walkin) print(o);
          else nav("/orders/" + o._id);
        }
      } catch (e) {
        if (walkin) {
          pad.current?.close();
          setPin("");
        }
        await refetch();
        await quote.refetch();
        throw e;
      }
    });
  }
  if (ticket)
    return (
      <div className="panel">
        <Ticket o={ticket} />
        <button className="btn" onClick={() => window.print()}>
          Print QR
        </button>{" "}
        <button
          onClick={() => {
            print(undefined);
            address("");
          }}
        >
          Next customer
        </button>
      </div>
    );
  if (!id) return <p>Choose items for a walk-in order.</p>;
  return (
    <>
      <h2>{walkin ? "Walk-in checkout" : "Your cart."}</h2>
      <div className="two">
        <div>
          <h3>{shops.find((s) => s._id === id)?.name}</h3>
          {cart.map((l, i) => (
            <div key={l._id} className="row foodline">
              <Photo index={foodIndex(l.name)} image={l.image} />
              <div className="grow">
                <b>{l.name}</b>
                <small>
                  {money(l.pricePaise * l.quantity)}
                  {menu &&
                    (!updated[i]?.available
                      ? " · Sold out"
                      : updated[i]?.pricePaise !== l.pricePaise
                        ? " · Now " + money(updated[i]!.pricePaise) + " each"
                        : "")}
                </small>
              </div>
              <Quantity
                value={l.quantity}
                change={(v) =>
                  change(
                    cart
                      .map((m) => (m === l ? { ...m, quantity: v } : m))
                      .filter((m) => m.quantity),
                  )
                }
              />
            </div>
          ))}
          {changed && (
            <button
              className="btn"
              onClick={() =>
                change(
                  updated.flatMap((m, i) =>
                    m?.available ? [{ ...m, quantity: cart[i].quantity }] : [],
                  ),
                )
              }
            >
              Accept new prices & remove unavailable items
            </button>
          )}
          {!walkin && (
            <Link to={base} className="link">
              Add more items
            </Link>
          )}
          <div className="row between">
            <h3>Total</h3>
            <h3>{money(total)}</h3>
          </div>
        </div>
        <div className="panel">
          <h3>Pick up by</h3>
          {deadline && !valid && slots.length > 0 && (
            <p>
              That time is no longer available. Next option:{" "}
              {time(
                (slots.find((t) => t.deadline > deadline) ?? slots[0]).deadline,
              )}
              .
            </p>
          )}
          <div className="slotgrid">
            {slots.map((s) => (
              <button
                className={
                  "choice " + (deadline === s.deadline ? "selected" : "")
                }
                key={s.deadline}
                onClick={() => pick(s.deadline)}
              >
                {time(s.deadline)}
              </button>
            ))}
          </div>
          {!slots.length && (
            <p>
              {quote.error?.message ??
                (quote.isLoading
                  ? "Checking pickup times…"
                  : shop?.paused
                    ? "Orders paused. Try another kitchen."
                    : "No slots fit today. Next opening " +
                      clockLabel(shop?.openMinute ?? 0) +
                      " IST tomorrow.")}
            </p>
          )}
          {!walkin &&
            quote.data?.alternatives?.map((a) => (
              <div className="foodline" key={a.items[0]._id}>
                <small>
                  Same dishes at {a.shop} · {money(a.total)} ·{" "}
                  {time(a.deadline)}
                </small>
                <button
                  className="link"
                  onClick={() => {
                    change(a.items);
                    pick(a.deadline);
                  }}
                >
                  Switch to {a.shop} & review
                </button>
              </div>
            ))}
          {walkin && (
            <label>
              Register no or student email
              <input
                name="studentId"
                placeholder="e.g. TEST2026001 or email"
                value={email}
                onChange={(e) => address(e.target.value)}
              />
            </label>
          )}
          {guest ? (
            <p>
              {simulator
                ? "Guest checkout · simulated payment. "
                : "Guest payment is unavailable. "}
              <Link className="link" to="/signin">
                Sign in for wallet
              </Link>
            </p>
          ) : (
            <>
              {wallet && (
                <p>
                  Balance {money(wallet.balancePaise)}{" "}
                  {wallet.balancePaise < total && (
                    <Link
                      className="link"
                      to={
                        "/wallet?amount=" + (total - wallet.balancePaise) / 100
                      }
                    >
                      Add {money(total - wallet.balancePaise)}
                    </Link>
                  )}
                </p>
              )}
              {walkin ? (
                <>
                  <button
                    className="btn wide"
                    disabled={
                      !email.trim() || !valid || busy || changed || !online
                    }
                    onClick={() => pad.current?.showModal()}
                  >
                    Hand device to student
                  </button>
                  <dialog
                    ref={pad}
                    onCancel={(e) => {
                      if (busy) e.preventDefault();
                    }}
                    onClose={() => setPin("")}
                  >
                    <h3>Confirm your order</h3>
                    <p>
                      {shop?.name} · {time(deadline)}
                    </p>
                    {cart.map((l) => (
                      <p key={l._id}>
                        {l.quantity} × {l.name}
                      </p>
                    ))}
                    <label>
                      Enter your PIN privately
                      <input
                        type="password"
                        autoComplete="off"
                        inputMode="numeric"
                        maxLength={4}
                        value={pin}
                        onChange={(e) => setPin(e.target.value)}
                      />
                    </label>
                    <div className="tabs">
                      <button
                        className="btn"
                        disabled={
                          pin.length !== 4 ||
                          busy ||
                          !valid ||
                          changed ||
                          !online
                        }
                        onClick={submit}
                      >
                        Place order · {money(total)}
                      </button>
                      <button
                        disabled={busy}
                        onClick={() => pad.current?.close()}
                      >
                        Cancel
                      </button>
                    </div>
                  </dialog>
                </>
              ) : (
                <label>
                  Student PIN {demo && "· Demo 1234"}
                  <input
                    type="password"
                    autoComplete="off"
                    placeholder="4 digits"
                    inputMode="numeric"
                    maxLength={4}
                    value={pin}
                    onChange={(e) => setPin(e.target.value)}
                  />
                </label>
              )}
            </>
          )}
          <small>Confirmed orders can only be cancelled by staff.</small>
          {!walkin && (
            <button
              disabled={
                busy ||
                changed ||
                !valid ||
                !online ||
                (guest && !simulator) ||
                (!guest && pin.length !== 4) ||
                !!(wallet && wallet.balancePaise < total)
              }
              onClick={submit}
              className="btn wide"
            >
              {guest ? "Reserve & continue" : "Place order"} · {money(total)}
            </button>
          )}
        </div>
      </div>
    </>
  );
}
function OrderRow({ o }: { o: Receipt }) {
  const { shops } = useApp();
  return (
    <Link className="orderrow" to={"/orders/" + o._id}>
      <div>
        <b>
          {o.token} · {shops.find((s) => s._id === o.shopId)?.name}
        </b>
        <small>
          {o.day} · {time(o.deadline)} · {money(o.totalPaise)}
        </small>
      </div>
      <span className="pill">{label(o.status)}</span>
      <ArrowRight />
    </Link>
  );
}
export function Orders({ history = false }) {
  const { user, setCart, cart, message } = useApp(),
    { run } = useAction(),
    nav = useNavigate();
  const orders = useData<Receipt[]>("/orders", 20000).data?.filter(
    (o) => closed.includes(o.status) === history,
  );
  if (!user) return <Navigate to="/signin" />;
  return (
    <>
      <h2>{history ? "Order history" : "My orders"}</h2>
      {orders?.map((o) => (
        <div key={o._id}>
          <OrderRow o={o} />
          {history && (
            <button
              className="link"
              onClick={() =>
                run(async () => {
                  const menu = await api<MenuItem[]>(menuPath(o.shopId));
                  const items = o.items.flatMap((i) => {
                    const m = menu.find(
                      (m) => m._id === i.itemId && m.available,
                    );
                    return m ? [{ ...m, quantity: i.quantity }] : [];
                  });
                  if (items.length !== o.items.length)
                    return message(
                      "Some items are unavailable. Please order from the menu.",
                    );
                  if (cart.length && !confirm("Replace your current cart?"))
                    return;
                  setCart(items);
                  nav("/cart");
                })
              }
            >
              Reorder at current prices
            </button>
          )}
        </div>
      ))}
      {!orders?.length && (
        <Empty text={history ? "No previous orders." : "No active orders."} />
      )}
    </>
  );
}
export function Ticket({ o }: { o: Receipt }) {
  const { shops } = useApp();
  return (
    <div className="ticketview">
      <span className="label">
        {shops.find((s) => s._id === o.shopId)?.name}
      </span>
      <h2>{o.token}</h2>
      {!closed.includes(o.status) && (
        <>
          <QRCodeSVG
            size={190}
            marginSize={2}
            value={JSON.stringify({ id: o._id, pickupCode: o.pickupCode })}
          />
          <p>Show this QR only to pickup staff.</p>
          <details className="secret">
            <summary>Can’t scan? Show pickup code</summary>
            <code>
              {JSON.stringify({ id: o._id, pickupCode: o.pickupCode })}
            </code>
          </details>
        </>
      )}
      <b>Booked for {time(o.deadline)}</b>
    </div>
  );
}
export function Track({ guest = false }) {
  const { id } = useParams(),
    { message } = useApp(),
    { busy, run } = useAction();
  const path = (guest ? "/guest/" : "/orders/") + id;
  const result = useQuery({
    queryKey: [path, location.hash],
    queryFn: async () =>
      guest
        ? api<{
            state: string;
            order?: Receipt;
            amountPaise: number;
            expiresAt: number;
          }>(path, undefined, "GET", undefined, location.hash.slice(1))
        : {
            state: "PAID",
            order: await api<Receipt>(path),
            amountPaise: 0,
            expiresAt: 0,
          },
    refetchInterval: guest ? 2000 : 10000,
  });
  const o = result.data?.order;
  useEffect(() => {
    if (
      guest &&
      localStorage.lastGuest === location.pathname + location.hash &&
      (result.error ||
        result.data?.state === "EXPIRED" ||
        (o && closed.includes(o.status)))
    )
      localStorage.removeItem("lastGuest");
  }, [guest, result.error, result.data?.state, o?.status]);
  const copy = () =>
    run(async () => {
      await navigator.clipboard.writeText(location.href);
      message("Tracking link copied");
    });
  if (!o)
    return (
      <div className="panel narrow">
        <h3>
          {result.error?.message ?? result.data?.state ?? "Loading your order…"}
        </h3>
        {result.data?.state === "PENDING" ? (
          <>
            <button className="link" onClick={copy}>
              Copy private recovery link
            </button>
            <p>
              Save this link before paying. Anyone with it can collect your
              food.
            </p>
            <p>
              Reserved until {time(result.data.expiresAt)}. This demonstration
              uses simulated funds.
            </p>
            <button
              className="btn"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await api("/simulator/" + id + "/pay", {});
                  await result.refetch();
                })
              }
            >
              Simulate payment · {money(result.data.amountPaise)}
            </button>
            <button
              className="link"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await api("/simulator/" + id + "/fail", {});
                  await result.refetch();
                })
              }
            >
              Simulate failure & release slot
            </button>
            <button
              className="link"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await api("/simulator/" + id + "/delay", {});
                  message("Settlement queued for the next recovery check.");
                })
              }
            >
              Simulate delayed confirmation
            </button>
          </>
        ) : (
          <Link className="link" to="/shops">
            Explore shops
          </Link>
        )}
      </div>
    );
  const phases = ["ACCEPTED", "PREPARING", "READY", "COLLECTED"];
  return (
    <div className="two">
      <div className="panel">
        <Ticket o={o} />
        {!guest && !closed.includes(o.status) && !o.arrivedAt && (
          <button
            className="link"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await api("/orders/" + o._id + "/arrival", {});
                await result.refetch();
              })
            }
          >
            I’m at the counter
          </button>
        )}
        {o.arrivedAt && <p>Checked in at {time(o.arrivedAt)}</p>}
        <button className="btn dark wide" onClick={copy}>
          <Copy size={17} />
          Copy tracking link
        </button>
      </div>
      <div>
        <span className="label">Order tracking · {o.day}</span>
        <h2 aria-live="polite">{label(o.status)}</h2>
        {["ACCEPTED", "PREPARING"].includes(o.status) &&
          ((o.estimatedReadyAt ?? 0) > o.deadline ||
            Date.now() > o.deadline) && (
            <p className="warning">
              Kitchen delayed · your booking is protected.
            </p>
          )}
        {o.estimatedReadyAt && (
          <p>
            {o.readyAt ? "Ready at" : "Estimated ready by"}{" "}
            {time(o.estimatedReadyAt)}
          </p>
        )}
        {o.status === "READY" && <p>Collect by {time(o.expiresAt!)}</p>}
        {phases.includes(o.status) && (
          <div className="timeline">
            {phases.map((s, i) => (
              <span
                key={s}
                className={i <= phases.indexOf(o.status) ? "done" : ""}
              >
                <i>
                  {i <= phases.indexOf(o.status) ? <Check size={16} /> : i + 1}
                </i>
                {label(s)}
              </span>
            ))}
          </div>
        )}
        {o.items.map((i) => (
          <div className="row between foodline" key={i.itemId}>
            {i.quantity} × {i.name} {i.done ? " · " + i.done + " prepared" : ""}
            <b>{money(i.pricePaise * i.quantity)}</b>
          </div>
        ))}
        {o.refunds?.map((r) => (
          <p key={r.id}>
            {r.item} · {r.quantity} refunded · {money(r.amount)} · {r.reason} (
            {r.state.toLowerCase()})
          </p>
        ))}
        <h3>Net paid · {money(o.totalPaise)}</h3>
        {o.status === "CANCELLED_BY_STAFF" && (
          <p>Refunded · {o.history.at(-1)?.reason}</p>
        )}
        {!guest && (
          <Link
            className="link"
            to={"/support?token=" + encodeURIComponent(o.token)}
          >
            Report an issue with {o.token}
          </Link>
        )}
      </div>
    </div>
  );
}
export function WalletPage() {
  const { simulator } = useApp();
  const { data: w, refetch } = useData<Wallet>("/wallet", 15000);
  const { run, busy } = useAction(),
    [amount, set] = useState(
      new URLSearchParams(location.search).get("amount") ?? "100",
    );
  if (!w) return <Empty text="Sign in as a student to view a wallet." />;
  const pay = (id: string) =>
    run(async () => {
      await api("/simulator/" + id + "/pay", {});
      await refetch();
    });
  return (
    <>
      <h2>Campus wallet.</h2>
      <div className="two">
        <div>
          <section className="panel inverse">
            <small>Available balance {simulator && "· simulated funds"}</small>
            <h2>{money(w.balancePaise)}</h2>
            <p>
              Payment unavailable? Show your student QR at the cash counter.
            </p>
            {simulator && (
              <>
                {" "}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    run(async () => {
                      await api(
                        "/wallet/intents",
                        { amountPaise: Math.round(+amount * 100) },
                        "POST",
                        crypto.randomUUID(),
                      );
                      await refetch();
                    });
                  }}
                >
                  <label>
                    Amount in rupees
                    <input
                      type="number"
                      min="1"
                      step="0.01"
                      max="1000"
                      required
                      value={amount}
                      onChange={(e) => set(e.target.value)}
                    />
                  </label>
                  <button disabled={busy} className="btn">
                    Add money
                  </button>
                </form>
                {w.pending.map((i) => (
                  <button
                    className="btn wide"
                    disabled={busy}
                    key={i._id}
                    onClick={() => pay(i._id)}
                  >
                    Pending · Simulate payment {money(i.amount)}
                  </button>
                ))}
              </>
            )}{" "}
          </section>
          <details>
            <summary>Show student QR for counter deposit</summary>
            <QRCodeSVG value={w.studentQr} marginSize={3} />
            <code>{w.studentQr}</code>
          </details>
        </div>
        <div>
          <h3>Transactions</h3>
          {w.ledger.length === 0 && <p>No transactions yet.</p>}
          {w.ledger.map((l) => (
            <div className="row between foodline" key={l._id}>
              <div>
                {l.kind}
                <small>
                  {new Date(l.at).toLocaleDateString()} · {time(l.at)}
                </small>
              </div>
              <b className={l.delta > 0 ? "good" : ""}>
                {l.delta > 0 ? "+" : "−"}
                {money(Math.abs(l.delta))}
              </b>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
