import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { dishes, outlets } from "@qless/shared";
import {
  ArrowUpRight,
  ArrowRight,
  Play,
  Timer,
  ShoppingBag,
  Menu,
  X,
  Clock3,
  Store,
  Wallet,
  QrCode,
  ChefHat,
  Activity,
  Pause,
  Utensils,
  Check,
  Coffee,
  Sandwich,
  Pizza,
  Salad,
} from "lucide-react";
import { Logo, Photo, Quantity, time, money, useApp } from "./common";
function HeroDemo() {
  const [sec, set] = useState(0),
    [playing, toggle] = useState(true);
  useEffect(() => {
    if (playing) {
      const t = setInterval(() => set((v) => (v + 1) % 33), 1000);
      return () => clearInterval(t);
    }
  }, [playing]);
  const ready = sec >= 28;
  return (
    <div className="scene">
      <div className="orb" />
      <svg
        className="rays"
        viewBox="0 0 100 80"
        fill="none"
        stroke="currentColor"
        strokeWidth="7"
        strokeLinecap="round"
      >
        <path d="M16 63 41 67 M20 23 53 46 M66 7 74 34" />
      </svg>
      <img
        className="herofood"
        src="/burger.png"
        alt="Crispy chicken burger with cheddar and fresh lettuce"
      />
      <svg
        className="swirl"
        viewBox="0 0 128 100"
        fill="none"
        stroke="currentColor"
        strokeWidth="4"
        strokeLinecap="round"
      >
        <path d="M120 9C125 71 50 67 77 35C99 9 125 85 8 83M28 65 6 83 30 96" />
      </svg>
      <button
        className="ticket"
        onClick={() => set(ready ? 0 : 28)}
        aria-label="Preview the next pickup status"
      >
        <span>Pickup token</span>
        <strong>CB-042</strong>
        <i />
      </button>
      <button
        className="status"
        onClick={() => toggle(!playing)}
        aria-label={playing ? "Pause order demo" : "Play order demo"}
      >
        <div className="row">
          <span className="cook">{ready ? <Check /> : <ChefHat />}</span>
          <div>
            <small>Campus Bites · Demo</small>
            <b>{ready ? "Ready for pickup" : "Preparing order"}</b>
          </div>
          <span className="timer">
            {playing ? <Timer size={16} /> : <Play size={16} />}00:
            {String(Math.max(0, 28 - sec)).padStart(2, "0")}
          </span>
        </div>
        <div className="bar">
          <i style={{ width: (ready ? 100 : 35 + sec * 2.25) + "%" }} />
        </div>
        <div className="row between">
          <small>
            {ready
              ? "Show your QR at pickup"
              : Math.max(1, 3 - Math.floor(sec / 10)) + " orders ahead"}
          </small>
          {playing ? <Pause size={13} /> : <Play size={13} />}
        </div>
      </button>
    </div>
  );
}
function MiniDemo() {
  const [shop, setShop] = useState(0),
    [qty, setQty] = useState([1, 0, 0]),
    [slot, pick] = useState(0),
    [phase, go] = useState(-1),
    [num, next] = useState(41);
  const outlet = outlets[shop],
    foods = outlet.foods.slice(0, 3);
  const points = foods.reduce((sum, n, i) => sum + dishes[n][4] * qty[i], 0);
  const [start] = useState(
    () => Math.ceil((Date.now() + 300000) / 600000) * 600000,
  );
  useEffect(() => {
    if (phase >= 0 && phase < 2) {
      const t = setTimeout(() => go(phase + 1), 2700);
      return () => clearTimeout(t);
    }
  }, [phase]);
  return (
    <div className="trial" id="demo">
      <div>
        <span className="label">Interactive demo</span>
        <h2>
          Take a<br />
          lunch break.
        </h2>
        <p>
          Try a simulated order. Each dish takes a different amount of kitchen
          time. Change your basket to see which slots fit.
        </p>
      </div>
      <div className="panel">
        {phase < 0 ? (
          <>
            <select
              aria-label="Sample shop"
              value={shop}
              onChange={(e) => {
                setShop(+e.target.value);
                pick(0);
                setQty([1, 0, 0]);
              }}
            >
              {outlets.map((o, i) => (
                <option key={i} value={i}>
                  {o.name}
                </option>
              ))}
            </select>
            {foods.map((n, i) => (
              <div className="row foodline" key={n}>
                <Photo index={n} />
                <div className="grow">
                  <b>{dishes[n][0]}</b>
                  <small>
                    {money(dishes[n][3] * 100)} · {dishes[n][4]} prep pts
                  </small>
                </div>
                <Quantity
                  value={qty[i]}
                  change={(v) => {
                    setQty(qty.map((q, j) => (j === i ? v : q)));
                    pick(0);
                  }}
                />
              </div>
            ))}
            <p>Pickup time · {points} prep points needed</p>
            <div className="row">
              {[6, 12, 30].map((p, i) => (
                <button
                  key={i}
                  disabled={points > p}
                  className={
                    "choice grow " + (slot === i + 1 ? "selected" : "")
                  }
                  onClick={() => pick(i + 1)}
                >
                  {time(start + i * 600000)}
                  <small>{p} pts free</small>
                </button>
              ))}
            </div>
            <button
              className="btn wide"
              disabled={!slot || !points}
              onClick={() => {
                go(0);
                next(num + 1);
              }}
            >
              {points > 30 ? "Reduce your basket" : "Generate demo token"}{" "}
              <ArrowRight />
            </button>
          </>
        ) : (
          <div className="center">
            <small>Simulated pickup · {outlet.name}</small>
            <h2>
              {outlet.code}-{String(num).padStart(3, "0")}
            </h2>
            <h3 aria-live="polite">
              {["Accepted", "Preparing", "Ready for pickup"][phase]}
            </h3>
            <div className="bar">
              <i style={{ width: ((phase + 1) * 100) / 3 + "%" }} />
            </div>
            <p>
              {time(start + (slot - 1) * 600000)} · {points} prep points
            </p>
            <button className="btn dark" onClick={() => go(-1)}>
              Try again
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
const info = {
  About:
    "QLess is a campus pre-ordering project designed to make short breaks more useful. Each shop manages its own preparation workload and collection queue.",
  Contact:
    "For an active order, show your token to the pickup team at the selected shop. For wallet questions, take your student QR to the campus top-up counter.",
  Privacy:
    "The demo uses a session cookie and browser storage for your basket and tracking links. Only use test information. Treat your pickup QR and guest link as private. The public board displays tokens only.",
  Terms:
    "This is a demonstration. All balances and payments are simulated. Orders can be cancelled by staff before they are ready. Uncollected orders expire ten minutes after the later of Ready and the booked pickup time.",
};
export default function Landing() {
  const { user } = useApp();
  const [open, set] = useState(false),
    [page, show] = useState<keyof typeof info>();
  return (
    <>
      <header>
        <div className="wrap nav">
          <Logo />
          <nav className={open ? "open" : ""} onClick={() => set(false)}>
            <a href="#how">How it works</a>
            <Link to="/shops">Explore shops</Link>
            <a href="#campus">For campus</a>
            <Link to="/rush">Rush demo</Link>
          </nav>
          <div className="row">
            <Link className="signin" to={user ? "/profile" : "/signin"}>
              {user ? "My account" : "Sign in"}
            </Link>
            <Link className="btn order" to="/shops">
              Order food <ArrowUpRight size={19} />
            </Link>
            <button
              className="mobile"
              aria-label="Menu"
              onClick={() => set(!open)}
            >
              {open ? <X /> : <Menu />}
            </button>
          </div>
        </div>
      </header>
      <main className="landing">
        <section className="hero wrap">
          <div className="pitch">
            <span className="label">
              <span className="pulse" /> Campus food, on your time
            </span>
            <h1>
              Your break
              <br />
              deserves better
              <br />
              than a{" "}
              <em>
                queue.
                <svg viewBox="0 0 300 24" preserveAspectRatio="none">
                  <path
                    d="M4 19Q112 -5 295 9Q200 8 82 22"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="6"
                    strokeLinecap="round"
                  />
                </svg>
              </em>
            </h1>
            <p>
              Discover campus food, book your pickup and get back to what
              matters. QLess keeps your food moving and your waiting time under
              control.
            </p>
            <div className="actions">
              <Link className="btn" to="/shops">
                Explore campus shops <ArrowRight size={20} />
              </Link>
              <a href="#how" className="video">
                <span>
                  <Play size={14} fill="currentColor" />
                </span>
                See how it works
              </a>
            </div>
          </div>
          <HeroDemo />
        </section>
        <div className="ribbon">
          <div>
            {[...outlets, ...outlets].map((o, i) => {
              const Icon = [Sandwich, Coffee, Utensils, Salad, Pizza][i % 5];
              return (
                <Link
                  key={i}
                  tabIndex={i >= 5 ? -1 : 0}
                  aria-hidden={i >= 5}
                  to={"/shops?q=" + encodeURIComponent(o.name)}
                >
                  <Icon />
                  {o.name}
                  <b>✳</b>
                </Link>
              );
            })}
          </div>
        </div>
        <section id="how" className="wrap block">
          <span className="label">How it works</span>
          <h2>
            Order ahead.
            <br />
            Arrive at the <em>right time.</em>
          </h2>
          <div className="steps">
            {[
              "Find your shop",
              "Pick food & a time",
              "Track your order",
              "Scan & collect",
            ].map((title, i) => {
              const Icon = [Store, ShoppingBag, Activity, QrCode][i];
              return (
                <article key={title}>
                  <div className="row between">
                    <Icon size={32} />0{i + 1}
                  </div>
                  <h3>{title}</h3>
                  <p>
                    {
                      [
                        "Compare campus menus, prices and the next available pickup.",
                        "Choose a deadline that fits your basket and the kitchen’s workload.",
                        "Follow your token from acceptance to Ready, with live updates.",
                        "Show your private QR at the counter and take your food.",
                      ][i]
                    }
                  </p>
                </article>
              );
            })}
          </div>
          <a className="btn dark" href="#demo">
            Try the demo <ArrowRight />
          </a>
        </section>
        <section className="inverse" id="campus">
          <div className="wrap block">
            <span className="label">For campus</span>
            <h2>
              Ten minutes of break.
              <br />
              <em>Twenty minutes in line?</em>
            </h2>
            <div className="two">
              <p>
                Long queues and unpredictable prep times eat into your day. An
                overloaded kitchen can miss pickup deadlines even when the order
                count looks small.
              </p>
              <p>
                QLess measures the work in each basket. Busy intervals help each
                shop refine its capacity. Unfinished work reduces upcoming
                availability, and customers keep their confirmed orders.
              </p>
            </div>
            <div className="features">
              {[
                "Campus shop discovery",
                "Adaptive pickup times",
                "Live tracking",
                "Kitchen load controls",
                "Private QR pickup",
                "Campus wallet",
              ].map((f, i) => {
                const Icon = [Store, Clock3, Activity, ChefHat, QrCode, Wallet][
                  i
                ];
                return (
                  <div key={f}>
                    <Icon />
                    {f}
                  </div>
                );
              })}
            </div>
            <Link className="btn" to="/signin">
              Open staff sign-in <ArrowUpRight />
            </Link>
          </div>
        </section>
        <section className="wrap block">
          <MiniDemo />
        </section>
        <section className="final">
          <div className="wrap block">
            <h2>
              Less waiting.
              <br />
              More living.
            </h2>
            <Link className="btn dark" to="/shops">
              Start ordering <ArrowRight />
            </Link>
          </div>
        </section>
      </main>
      <footer className="wrap block">
        <Logo />
        <p>Skip the queue. Keep your break.</p>
        <div className="row">
          <a href="#demo">Product</a>
          <Link to="/home">For students</Link>
          <a href="#campus">For shops</a>
          {Object.keys(info).map((k) => (
            <button key={k} onClick={() => show(k as keyof typeof info)}>
              {k}
            </button>
          ))}
        </div>
      </footer>
      {page && (
        <dialog
          ref={(d) => {
            if (d && !d.open) d.showModal();
          }}
          onClose={() => show(undefined)}
        >
          <button onClick={() => show(undefined)} aria-label="Close">
            <X />
          </button>
          <h3>{page}</h3>
          <p>{info[page]}</p>
        </dialog>
      )}
    </>
  );
}
