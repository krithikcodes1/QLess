import { Editor } from "./Adjust";
import Rush from "./Rush";
import { createRoot } from "react-dom/client";
import { useState, useEffect, type FormEvent } from "react";
import {
  BrowserRouter,
  Routes,
  Route,
  Link,
  NavLink,
  useLocation,
  useNavigate,
  Navigate,
} from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { io } from "socket.io-client";
import { ArrowRight, ShoppingBag, UserRound, ArrowLeft } from "lucide-react";
import {
  api,
  cache,
  ctx,
  useApp,
  useData,
  useAction,
  Logo,
  type Person,
  type Store,
  type Line,
} from "./common";
import {
  Discover,
  MenuPage,
  Cart,
  Orders,
  Track,
  WalletPage,
} from "./Customer";
import { Staff, Counter, Admin, Board } from "./Staff";
import { SupportPage, LegalPage, SecurityPage, WelcomePage } from "./ReadinessPages";
import "@fontsource-variable/inter/index.css";
import "@fontsource-variable/manrope/index.css";
import "./style.css";
function SignIn() {
  const { demo, shops, cart, message } = useApp(),
    { run, busy } = useAction(),
    nav = useNavigate();
  const [register, toggle] = useState(false);
  const [recover, reset] = useState(false),
    [inbox, setInbox] = useState(""),
    [regRole, setRegRole] = useState<"student" | "kitchen" | "owner" | "counter" | "admin">("student"),
    [codeVal, setCodeVal] = useState("");
  const enter = (method: string, body: unknown) =>
    run(async () => {
      await api("/auth/" + method, body);
      if (method === "recover") {
        reset(false);
        setInbox("");
        message("Credentials updated. Sign in with your new password.");
        return;
      }
      cache.clear();
      const me = await cache.fetchQuery({
        queryKey: ["/session"],
        queryFn: () => api<Person>("/session"),
      });
      nav(
        me.role === "student"
          ? me.shops.length
            ? "/staff/" + me.shops[0]._id
            : cart.length
              ? "/cart"
              : "/home"
          : "/" + me.role,
        { replace: true },
      );
    });
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const raw = Object.fromEntries(new FormData(e.currentTarget));
    enter(
      recover ? "recover" : register ? "register" : "login",
      register ? { ...raw, role: regRole } : raw,
    );
  };
  return (
    <div className="wrap auth">
      <Logo />
      <div className="two">
        <div>
          <Link className="row" to="/">
            <ArrowLeft size={16} />
            Back
          </Link>
          <div className="row" style={{ gap: 8, marginTop: 18 }}>
            <button
              type="button"
              className={"chip " + (!register && !recover ? "active" : "")}
              onClick={() => {
                toggle(false);
                reset(false);
                setInbox("");
              }}
            >
              Sign In
            </button>
            <button
              type="button"
              className={"chip " + (register && !recover ? "active" : "")}
              onClick={() => {
                toggle(true);
                reset(false);
                setInbox("");
              }}
            >
              Register Account
            </button>
          </div>
          <h2 style={{ marginTop: 18 }}>
            {recover
              ? "Reset credentials"
              : register
                ? "Join QLess."
                : "Welcome back."}
          </h2>
          <form key={String(recover) + register + regRole} onSubmit={submit}>
            {register && !recover && (
              <div style={{ marginBottom: 16 }}>
                <small style={{ marginBottom: 8, fontWeight: 700, color: "var(--ink)" }}>
                  Account Role
                </small>
                <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                  {(["student", "kitchen", "owner", "counter", "admin"] as const).map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setRegRole(r)}
                      className={"chip " + (regRole === r ? "active" : "")}
                      style={{ textTransform: "capitalize" }}
                    >
                      {r}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <label>
              Email
              <input
                required
                type="email"
                name="email"
                onChange={() => setInbox("")}
                placeholder="you@example.com"
              />
            </label>
            {register && regRole === "student" && (
              <label>
                Register number
                <input
                  required
                  name="registerNo"
                  minLength={4}
                  maxLength={24}
                  pattern={"[A-Za-z0-9\\-]{4,24}"}
                  placeholder="e.g. 2025506094"
                  title="4 to 24 letters, numbers, or hyphens"
                />
              </label>
            )}
            {register && regRole === "kitchen" && (
              <label>
                Assigned Kitchen / Shop
                <select name="shopId" defaultValue={shops[0]?._id}>
                  {shops.map((s) => (
                    <option key={s._id} value={s._id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {register && regRole === "owner" && (
              <label>
                Shop Name
                <input
                  required
                  name="shopName"
                  minLength={2}
                  maxLength={80}
                  placeholder="e.g. Campus Brews"
                />
              </label>
            )}
            <label>
              {recover ? "New password" : "Password"}
              <input
                required
                name="password"
                type="password"
                minLength={8}
                placeholder="At least 8 characters"
              />
            </label>
            {(register || recover) && (
              <>
                <label>
                  {recover ? "New ordering PIN" : "4-digit PIN"}
                  <input
                    required
                    pattern="[0-9]{4}"
                    name="pin"
                    type="password"
                    inputMode="numeric"
                    placeholder="4 digits"
                  />
                </label>
                <button
                  type="button"
                  className="link"
                  disabled={busy}
                  onClick={(e) => {
                    const email = String(
                      new FormData(e.currentTarget.form!).get("email"),
                    );
                    setInbox("");
                    run(async () => {
                      const r = await api<{ previewCode?: string }>(
                        "/auth/challenge",
                        { email, purpose: register ? "register" : "recover" },
                      );
                      if (r.previewCode) setCodeVal(r.previewCode);
                      setInbox(
                        r.previewCode
                          ? "Verification code · " + r.previewCode
                          : "Check your email. The code expires in 10 minutes.",
                      );
                    });
                  }}
                >
                  Send verification code
                </button>
                <p role="status">{inbox}</p>
                <label>
                  Verification code
                  <input
                    name="code"
                    required
                    value={codeVal}
                    onChange={(e) => setCodeVal(e.target.value)}
                    pattern="[0-9]{6}"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                  />
                </label>
              </>
            )}
            <button disabled={busy} className="btn">
              {recover
                ? "Reset password and PIN"
                : register
                  ? `Create ${regRole} account`
                  : "Sign in"}
              <ArrowRight />
            </button>
          </form>
          <button
            className="link"
            onClick={() => {
              toggle(!recover && !register);
              reset(false);
              setInbox("");
            }}
          >
            {register || recover
              ? "Already registered? Sign in"
              : "New student? Create account"}
          </button>
          {!recover && !register && (
            <div>
              <button className="link" onClick={() => reset(true)}>
                Forgot password or PIN?
              </button>
            </div>
          )}
        </div>
        <div className="panel">
          {demo && (
            <>
              <span className="label">Demo accounts</span>
              <h3>Try a role</h3>
              <p>
                Simulated payments only. Student PIN <b>1234</b>.
              </p>
              {["student", "kitchen", "owner", "counter", "admin"].map(
                (account) => (
                  <button
                    key={account}
                    className="role"
                    disabled={busy}
                    onClick={() => enter("demo", { account })}
                  >
                    {account}
                    <ArrowRight size={18} />
                  </button>
                ),
              )}
            </>
          )}
          <Link className="btn dark wide" to="/shops">
            Continue as visitor
          </Link>
        </div>
      </div>
    </div>
  );
}
function Profile() {
  const { user, logout } = useApp();
  if (!user) return <Navigate to="/signin" />;
  return (
    <div className="panel narrow">
      <h3>{user.email}</h3>
      {user.registerNo && <p>Register no · {user.registerNo}</p>}
      <p>Main campus · {user.role}</p>
      {user.shops.map((s) => (
        <Link className="role" key={s._id} to={"/staff/" + s._id}>
          {s.name} · {s.role} <ArrowRight />
        </Link>
      ))}
      {user.role !== "student" && (
        <Link className="role" to={"/" + user.role}>
          {user.role} dashboard
        </Link>
      )}
      {user.role === "student" && (
        <Editor
          button="Apply to run a shop"
          title="Shop application"
          save={async (f) => {
            await api("/shop-requests", { name: f.get("name") });
          }}
        >
          <p>
            Campus administration reviews the request. After approval, open your
            shop to configure hours, menu and capacity.
          </p>
          <label>
            Shop name
            <input name="name" required />
          </label>
        </Editor>
      )}
      <button className="btn dark wide" onClick={logout}>
        Sign out on all devices
      </button>
    </div>
  );
}
function App() {
  const loc = useLocation(),
    nav = useNavigate();
  const [cart, setCart] = useState<Line[]>(() =>
    JSON.parse(sessionStorage.getItem("cart") || "[]"),
  );
  useEffect(() => sessionStorage.setItem("cart", JSON.stringify(cart)), [cart]);
  const [msg, message] = useState(""),
    [online, setOnline] = useState(false);
  const { data: settings } = useData<{
    gateway: string;
    demo: boolean;
    domain: string;
  }>("/health");
  const { data: session, isPending } = useData<Person | null>("/session");
  const user = session ?? undefined;
  const shops = useData<Store[]>("/shops").data ?? [];
  useEffect(() => {
    if (!loc.hash || loc.pathname !== "/") window.scrollTo(0, 0);
  }, [loc.pathname, loc.hash]);
  useEffect(() => {
    if (msg) {
      const t = setTimeout(() => message(""), 4800);
      return () => clearTimeout(t);
    }
  }, [msg]);
  useEffect(() => {
    const socket = io({ transports: ["websocket", "polling"] });
    let version = 0;
    let timer: number | undefined;
    const offline = () => {
      version++;
      clearTimeout(timer);
      setOnline(false);
    };
    const reconnect = async () => {
      offline();
      const attempt = version;
      try {
        await cache.refetchQueries(
          {
            type: "active",
            predicate: (q) =>
              String(q.queryKey[0]).includes("/quote") ||
              String(q.queryKey[0]).includes("/slots") ||
              q.queryKey[0] === "/shops",
          },
          { throwOnError: true },
        );
        if (version !== attempt || !socket.connected || !navigator.onLine)
          return;
        setOnline(true);
        cache.invalidateQueries({
          predicate: (q) => q.queryKey[0] !== "/session",
        });
      } catch {
        if (version === attempt && socket.connected)
          timer = window.setTimeout(reconnect, 2000);
      }
    };
    socket.on("disconnect", (reason) => {
      offline();
      if (reason === "io server disconnect") {
        cache.clear();
        socket.connect();
      }
    });
    socket.on("subscribed", reconnect);
    socket.on("connect_error", offline);
    window.addEventListener("offline", offline);
    window.addEventListener("online", reconnect);
    socket.onAny((event, payload) => {
      if (event === "shops:changed")
        cache.invalidateQueries({ queryKey: ["/session"] });
      if (event === "subscribed") return;
      if (event === "delay:notice")
        message(
          "Your kitchen is running late. Check your new pickup estimate.",
        );
      if (event === "order:status" && payload.status === "READY")
        message("Your order is ready for pickup!");
      cache.invalidateQueries({
        predicate: (q) => {
          const path = String(q.queryKey[0]);
          if (!path || path === "/session" || path === "/health") return false;
          if (event === "wallet:update") return path === "/wallet";
          if (event === "menu:update") return path.includes("/menu");
          if (event === "slot:update")
            return (
              path === "/shops" ||
              (path.includes(payload.shopId) &&
                (path.includes("slots") || path.includes("quote")))
            );
          return (
            event !== "order:arrived" &&
            !path.includes("slots") &&
            !path.includes("/menu")
          );
        },
      });
    });
    return () => {
      offline();
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", reconnect);
      socket.close();
    };
  }, [user?.id]);
  async function logout() {
    try {
      await api("/auth/logout", {});
      setCart([]);
      cache.clear();
      nav("/signin");
    } catch {
      message("Unable to sign out. Check your connection.");
    }
  }
  const guest = !user;
  const ops =
    user && (user.role !== "student" || loc.pathname.startsWith("/staff/"));
  const last = localStorage.lastGuest;
  const links = guest
    ? [
        ["/shops", "Explore shops"],
        ...(/^\/guest\/[0-9a-f-]+#[\w-]+$/.test(last)
          ? [[last, "My order"]]
          : []),
      ]
    : ops
      ? [
          ...(user.role === "admin"
            ? [["/admin", "Campus overview"]]
            : user.role === "counter"
              ? [["/counter", "Cash deposits"]]
              : [["/home", "Student view"]]),
          ...user.shops.map((s) => ["/staff/" + s._id, s.name]),
        ]
      : [
          ...(user ? [["/home", "Home"]] : []),
          ["/shops", "Explore shops"],
          ["/orders", "My orders"],
          ["/history", "History"],
          ["/wallet", "Wallet"],
          ["/support", "Support"],
        ];

  const appNav = (
    <header>
      <div className="wrap nav appnav">
        <Logo />
        <nav>
          {links.map(([path, label]) => (
            <NavLink key={path} to={path}>
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="row">
          <Link
            aria-label={guest ? "Sign in" : "Profile"}
            to={guest ? "/signin" : "/profile"}
            className="row"
          >
            {guest ? "Sign in" : <UserRound />}
          </Link>
          {ops ? (
            <button onClick={logout}>Sign out</button>
          ) : (
            <Link aria-label="Cart" className="btn order" to="/cart">
              <ShoppingBag size={18} />{" "}
              {cart.reduce((n, i) => n + i.quantity, 0)}
            </Link>
          )}
        </div>
      </div>
    </header>
  );
  return (
    <ctx.Provider
      value={{
        user,
        shops,
        cart,
        setCart,
        online,
        simulator: settings?.gateway === "simulator",
        demo: !!settings?.demo,
        domain: settings?.domain ?? "campus.test",
        logout,
        message,
      }}
    >
      {msg && (
        <button className="toast" role="alert" onClick={() => message("")}>
          {msg} ×
        </button>
      )}
      {!online && (
        <div className="offline">Reconnecting to the kitchen…</div>
      )}
      <Routes>
        <Route
          path="/"
          element={
            user ? (
              user.role === "admin" ? (
                <Navigate to="/admin" replace />
              ) : user.role === "counter" ? (
                <Navigate to="/counter" replace />
              ) : user.shops.length > 0 ? (
                <Navigate to={"/staff/" + user.shops[0]._id} replace />
              ) : (
                <Navigate to="/home" replace />
              )
            ) : (
              <WelcomePage />
            )
          }
        />
        <Route path="/rush" element={<Rush />} />
        <Route path="/signin" element={<SignIn />} />
        <Route path="/board/:shopId" element={<Board />} />
        <Route
          path="*"
          element={
            isPending ? (
              <div className="empty">Loading…</div>
            ) : (
              <>
                {appNav}
                <main className="wrap work">
                  <Routes>
                    <Route
                      path="/home"
                      element={
                        user ? <Discover home /> : <Navigate to="/signin" />
                      }
                    />
                    <Route path="/shops" element={<Discover />} />
                    <Route path="/shops/:shopId" element={<MenuPage />} />
                    <Route path="/cart" element={<Cart />} />
                    <Route path="/wallet" element={<WalletPage />} />
                    <Route path="/orders" element={<Orders />} />
                    <Route path="/history" element={<Orders history />} />
                    <Route path="/orders/:id" element={<Track />} />
                    <Route path="/guest/:id" element={<Track guest />} />
                    <Route path="/profile" element={<Profile />} />
                    <Route path="/support" element={<SupportPage />} />
                    <Route path="/legal" element={<LegalPage />} />
                    <Route path="/security" element={<SecurityPage />} />
                    <Route path="/staff/:shopId" element={<Staff />} />
                    <Route path="/counter" element={<Counter />} />
                    <Route path="/admin" element={<Admin />} />
                    <Route path="*" element={<Navigate to="/" />} />
                  </Routes>
                </main>
                <footer
                  className="wrap row"
                  style={{
                    justifyContent: "space-between",
                    padding: "24px 0 36px",
                    opacity: 0.72,
                    fontSize: "0.85rem",
                  }}
                >
                  <span>QLess Campus Food Operations</span>
                  <div className="row" style={{ gap: 16 }}>
                    <Link to="/support">Support</Link>
                    <Link to="/security">Security</Link>
                    <Link to="/legal">Privacy &amp; Terms</Link>
                    <Link to="/rush">Rush Lab</Link>
                  </div>
                </footer>
              </>
            )
          }
        />
      </Routes>
    </ctx.Provider>
  );
}
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={cache}>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </QueryClientProvider>,
);
