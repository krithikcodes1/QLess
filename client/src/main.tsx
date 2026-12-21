import { Authenticator, Invitations, type Enrollment } from "./Access";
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
import { StudentDirectUpiRoute } from "./DirectUpiCheckout";
import { Staff, Counter, Admin, Board } from "./Staff";
import {
  SupportPage,
  LegalPage,
  SecurityPage,
  WelcomePage,
} from "./ReadinessPages";
import "@fontsource-variable/inter/index.css";
import "@fontsource-variable/manrope/index.css";
import "./style.css";
const COUNTRY_CODES = [
  { code: "+91", label: "+91 (IN)" },
  { code: "+1", label: "+1 (US/CA)" },
  { code: "+44", label: "+44 (UK)" },
  { code: "+61", label: "+61 (AU)" },
  { code: "+65", label: "+65 (SG)" },
  { code: "+971", label: "+971 (AE)" },
  { code: "+49", label: "+49 (DE)" },
  { code: "+81", label: "+81 (JP)" },
];

function VerificationCode({
  purpose,
  channel,
  target,
}: {
  purpose: "register" | "recover";
  channel: "email" | "phone";
  target: string;
}) {
  const { busy, run } = useAction();
  const [sent, setSent] = useState<{ previewCode?: string }>();
  const [challengeError, setChallengeError] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!seconds) return;
    const timer = setTimeout(() => setSeconds(seconds - 1), 1000);
    return () => clearTimeout(timer);
  }, [seconds]);
  const send = () =>
    run(async () => {
      setChallengeError(null);
      try {
        const result = await api<{ previewCode?: string }>("/auth/challenge", {
          purpose,
          channel,
          [channel]: target,
        });
        setCode("");
        setSent(result);
        setSeconds(30);
      } catch (err) {
        setChallengeError(
          err instanceof Error
            ? err.message
            : "Could not send verification code.",
        );
        throw err;
      }
    });
  return (
    <div style={{ marginBottom: 18 }}>
      <button
        type="button"
        className="chip"
        disabled={!target || busy || seconds > 0}
        onClick={send}
      >
        {busy
          ? "Sending…"
          : seconds
            ? `Resend in ${seconds}s`
            : sent
              ? "Resend code"
              : "Send verification code"}
      </button>
      {challengeError && (
        <p role="alert" style={{ color: "var(--red-text)" }}>
          {challengeError}
        </p>
      )}
      <p role="status">
        {sent?.previewCode
          ? `Demo inbox · ${sent.previewCode}`
          : sent
            ? purpose === "recover"
              ? "If this contact is registered, a code will arrive shortly. It expires in 10 minutes."
              : `Check your ${channel === "phone" ? "messages" : "email"}. Your code expires in 10 minutes.`
            : "Request a code to verify this contact."}
      </p>
      <label>
        Verification code
        <input
          required
          name="code"
          inputMode="numeric"
          pattern="[0-9]{6}"
          autoComplete="one-time-code"
          maxLength={6}
          placeholder="6 digits"
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
        />
      </label>
    </div>
  );
}

export function SignIn() {
  const { demo, localEmail, staging, domain, shops, cart, message } = useApp(),
    { run, busy } = useAction(),
    nav = useNavigate(),
    loc = useLocation();
  const invited = new URLSearchParams(loc.search).get("invited") === "1";
  const [mfa, setMfa] = useState<{ enrollment?: Enrollment }>();
  const [authError, setAuthError] = useState<string | null>(null);
  const [register, toggle] = useState(false);
  const [recover, reset] = useState(false),
    [regRole, setRegRole] = useState<
      "student" | "kitchen" | "owner" | "counter" | "admin"
    >("student"),
    [selectedChannel, setChannel] = useState<"phone" | "email">("email"),
    [countryCode, setCountryCode] = useState("+91"),
    [phoneLocal, setPhoneLocal] = useState(""),
    [email, setEmail] = useState("");
  const campusOnly = staging || (register && !demo && !localEmail);
  const channel = campusOnly || localEmail ? "email" : selectedChannel;
  const target =
    channel === "email"
      ? email.trim().toLowerCase()
      : phoneLocal && countryCode + phoneLocal;

  const enter = (method: string, body: unknown) =>
    run(async () => {
      setAuthError(null);
      try {
        const result = await api<{
          mfaRequired?: boolean;
          enrollment?: Enrollment;
        }>("/auth/" + method, body);
        if (method === "login" && result?.mfaRequired) {
          setMfa(result);
          return;
        }
        setMfa(undefined);
        if (method === "recover") {
          reset(false);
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
      } catch (err) {
        setAuthError(
          err instanceof Error ? err.message : "Authentication failed.",
        );
        throw err;
      }
    });
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const raw = Object.fromEntries(new FormData(e.currentTarget));
    if (!register && !recover) {
      enter("login", raw);
      return;
    }
    enter(recover ? "recover" : "register", {
      ...raw,
      channel,
      [channel]: target,
      ...(register ? { role: regRole } : {}),
    });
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
                setMfa(undefined);
                toggle(false);
                reset(false);
              }}
            >
              Sign In
            </button>
            <button
              type="button"
              className={"chip " + (register && !recover ? "active" : "")}
              onClick={() => {
                setMfa(undefined);
                toggle(true);
                reset(false);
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
          {invited && !register && !recover && (
            <p role="status" data-testid="invite-accepted-banner">
              Invitation accepted. Sign in again to activate your updated role
              and permissions.
            </p>
          )}
          {recover && (
            <p role="status" data-testid="staff-recovery-notice">
              Verify your registered email or mobile number with a 6-digit code
              to reset your password and 4-digit ordering PIN.
            </p>
          )}
          <form
            key={String(recover) + register + regRole + channel}
            onSubmit={submit}
          >
            {register && !recover && demo && (
              <div style={{ marginBottom: 16 }}>
                <small
                  style={{
                    marginBottom: 8,
                    fontWeight: 700,
                    color: "var(--ink)",
                  }}
                >
                  Account Role
                </small>
                <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                  {(
                    ["student", "kitchen", "owner", "counter", "admin"] as const
                  ).map((r) => (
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

            {!register && !recover ? (
              <label>
                {localEmail
                  ? "Email address"
                  : "Email or Mobile Number (with country code)"}
                <input
                  required
                  type="text"
                  name="email"
                  onChange={() => setMfa(undefined)}
                  placeholder={
                    localEmail
                      ? "you@example.com"
                      : "you@campus.edu or +919876543210"
                  }
                />
              </label>
            ) : (
              <>
                {localEmail ? (
                  <p>
                    Use an inbox you can access. QLess will email you a
                    six-digit code.
                  </p>
                ) : staging ? (
                  <p>Use a test inbox ending in @{domain}. Enter synthetic data only.</p>
                ) : campusOnly ? (
                  <p>Use your college email ending in @{domain}.</p>
                ) : (
                  <div className="row" style={{ gap: 8, marginBottom: 16 }}>
                    <button
                      type="button"
                      onClick={() => setChannel("email")}
                      className={
                        "chip " + (channel === "email" ? "active" : "")
                      }
                    >
                      Email address
                    </button>
                    <button
                      type="button"
                      onClick={() => setChannel("phone")}
                      className={
                        "chip " + (channel === "phone" ? "active" : "")
                      }
                    >
                      Mobile number
                    </button>
                  </div>
                )}

                {channel === "phone" ? (
                  <label>
                    Mobile Number
                    <div className="row" style={{ gap: 8, marginTop: 7 }}>
                      <select
                        value={countryCode}
                        onChange={(e) => {
                          setCountryCode(e.target.value);
                        }}
                        style={{ width: 125, flexShrink: 0 }}
                        aria-label="Country code"
                      >
                        {COUNTRY_CODES.map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                      <input
                        required
                        type="tel"
                        inputMode="numeric"
                        pattern="[0-9]{6,14}"
                        value={phoneLocal}
                        onChange={(e) => {
                          setPhoneLocal(e.target.value.replace(/\D/g, ""));
                        }}
                        placeholder="9876543210"
                        style={{ marginTop: 0 }}
                      />
                    </div>
                  </label>
                ) : (
                  <label>
                    Email Address
                    <input
                      required
                      type="email"
                      name="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder={
                        campusOnly ? "you@" + domain : "you@campus.edu"
                      }
                    />
                  </label>
                )}
              </>
            )}

            {register && regRole === "student" && (
              <label>
                Register number
                <input
                  required
                  name="registerNo"
                  minLength={4}
                  maxLength={24}
                  pattern={"[A-Za-z0-9\\-]{4,24}"}
                  placeholder="e.g. TEST2026001"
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
            {mfa && !register && !recover && (
              <Authenticator setup={mfa.enrollment} />
            )}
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
                <VerificationCode
                  key={JSON.stringify([recover, regRole, channel, target])}
                  purpose={recover ? "recover" : "register"}
                  channel={channel}
                  target={target}
                />
              </>
            )}
            {authError && (
              <p
                role="alert"
                style={{ color: "var(--red-text)" }}
                data-testid="auth-error-alert"
              >
                {authError}
              </p>
            )}
            <button disabled={busy} className="btn">
              {recover
                ? "Reset password and PIN"
                : register
                  ? "Create account"
                  : mfa
                    ? "Verify and sign in"
                    : "Sign in"}
              <ArrowRight />
            </button>
          </form>
          <button
            className="link"
            onClick={() => {
              setMfa(undefined);
              toggle(!recover && !register);
              reset(false);
            }}
          >
            {register || recover
              ? "Already registered? Sign in"
              : "New student? Create account"}
          </button>
          {!recover && !register && (
            <div>
              <button
                className="link"
                onClick={() => {
                  setMfa(undefined);
                  reset(true);
                }}
              >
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
      <Link className="role" to="/security">
        Security &amp; authenticator
      </Link>
      <Invitations />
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
            After campus approval, accept the owner invitation in your profile
            to set up the shop.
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
    localEmail: boolean;
    staging: boolean;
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
        localEmail: !!settings?.localEmail,
        staging: !!settings?.staging,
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
      {!online && <div className="offline">Reconnecting to the kitchen…</div>}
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
                    <Route path="/upi-checkout" element={<StudentDirectUpiRoute />} />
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
