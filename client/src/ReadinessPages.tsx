import { DeletionPanel, DeletionQueue } from "./Privacy";
import { Authenticator, type Enrollment } from "./Access";
import { useState, useEffect, type FormEvent } from "react";
import { Link } from "react-router-dom";
import {
  ShieldCheck,
  LifeBuoy,
  FileText,
  Trash2,
  KeyRound,
  ArrowRight,
  Flame,
  QrCode,
} from "lucide-react";
import { api, useApp, useData, useAction, Logo, type Store } from "./common";

type Ticket = {
  _id: string;
  category: "refund" | "order" | "account" | "other";
  subject: string;
  description: string;
  token?: string;
  status: "open" | "in_review" | "resolved";
  resolution?: string;
  createdAt: number;
};

type SessionInfo = {
  _id: string;
  device: string;
  ip: string;
  createdAt: number;
  lastSeen: number;
};

const WELCOME_DISHES = [
  {
    id: "burger",
    name: "Classic Smash Burger",
    shop: "Campus Bites",
    token: "CB-042",
    pts: 5,
    img: "/burger.png",
    accent: "#107442",
  },
  {
    id: "latte",
    name: "Iced Oat Latte",
    shop: "The Coffee Corner",
    token: "CC-019",
    pts: 2,
    img: "/menu.png",
    accent: "#1D4ED8",
  },
  {
    id: "dosa",
    name: "Ghee Masala Dosa",
    shop: "Spice Station",
    token: "SS-108",
    pts: 4,
    img: "/menu.png",
    accent: "#B45309",
  },
];

export function WelcomePage() {
  const { shops } = useApp();
  const [tick, setTick] = useState(0);
  const [tilt, setTilt] = useState({ x: 0, y: 0 });

  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, []);

  const openShops = shops.filter((s: Store) => !s.paused).length;
  const dish = WELCOME_DISHES[Math.floor(tick / 4) % WELCOME_DISHES.length];
  const stageIdx = tick % 4;
  const stageNames = ["Accepted", "Cooking", "Ready Now", "QR Scanned ✓"];
  const secsLeft = 45 - (tick % 45);

  return (
    <div className="welcome-page" style={{ minHeight: "100vh", background: "#FF3D14", color: "#111111" }}>
      <header style={{ background: "#EFE9DD", borderBottom: "2px solid #111111" }}>
        <div className="wrap nav">
          <Logo />
          <div className="row" style={{ gap: 12 }}>
            <Link className="btn secondary order" to="/shops">
              Browse kitchens <ArrowRight size={15} />
            </Link>
            <Link className="btn order" to="/signin">
              Sign in <ArrowRight size={15} />
            </Link>
          </div>
        </div>
      </header>
      <main className="wrap" style={{ paddingBlock: "clamp(36px, 5vw, 72px)" }}>
        <section className="hero" style={{ paddingBlock: 0, gap: "4vw", alignItems: "center" }}>
          <div className="pitch">
            <span
              className="label"
              style={{
                background: "#F8F4EC",
                color: "#111111",
                padding: "6px 14px",
                borderRadius: 999,
                border: "1.5px solid #111111",
                width: "fit-content",
              }}
            >
              <span className="pulse" style={{ background: "#107442", marginLeft: 0 }} />{" "}
              {openShops} / {shops.length || 5} KITCHENS LIVE NOW
            </span>
            <h1 style={{ color: "#111111" }}>
              Skip the queue.
              <br />
              Keep your{" "}
              <span
                style={{
                  background: "#FFD426",
                  color: "#111111",
                  padding: "0 14px",
                  borderRadius: 12,
                  border: "2px solid #111111",
                  display: "inline-block",
                }}
              >
                break.
              </span>
            </h1>
            <p style={{ color: "#111111", fontWeight: 550 }}>
              Real-time kitchen capacity, 10-minute pickup slots, and instant
              QR collection—so your food is ready the moment you walk up.
            </p>
            <div className="actions">
              <Link className="btn" to="/signin" style={{ background: "#111111", color: "#F8F4EC" }}>
                Sign in to order <ArrowRight size={17} />
              </Link>
              <Link
                className="btn secondary"
                to="/shops"
                style={{ background: "#F8F4EC", color: "#111111" }}
              >
                Continue as guest <ArrowRight size={17} />
              </Link>
            </div>
          </div>

          {/* Mouse-reactive 3D tilt showcase card */}
          <div
            onMouseMove={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              const x = ((e.clientX - r.left) / r.width - 0.5) * 8;
              const y = ((e.clientY - r.top) / r.height - 0.5) * -8;
              setTilt({ x, y });
            }}
            onMouseLeave={() => setTilt({ x: 0, y: 0 })}
            className="panel stack"
            style={{
              borderRadius: 24,
              border: "2px solid #111111",
              background: "#F8F4EC",
              boxShadow: "8px 8px 0 #111111",
              gap: 18,
              transform: `perspective(900px) rotateX(${tilt.y}deg) rotateY(${tilt.x}deg)`,
              transition: "transform 0.18s ease-out",
            }}
          >
            {/* Floating Dish + Auto-cycling Token */}
            <div className="row between" style={{ alignItems: "center" }}>
              <div className="row" style={{ gap: 14 }}>
                <img
                  key={dish.id}
                  src={dish.img}
                  alt={dish.name}
                  className="float-food"
                  style={{
                    width: 76,
                    height: 76,
                    objectFit: "cover",
                    borderRadius: 16,
                    border: "2px solid #111111",
                    background: "#FFD426",
                  }}
                />
                <div>
                  <span
                    className="pill"
                    style={{
                      background: dish.accent,
                      color: "#fff",
                      fontSize: 10,
                      fontFamily: "var(--mono)",
                      padding: "4px 10px",
                      marginBottom: 5,
                      display: "inline-block",
                    }}
                  >
                    LIVE · {dish.token}
                  </span>
                  <strong style={{ display: "block", fontSize: 18 }}>{dish.name}</strong>
                  <small>
                    {dish.shop} · {dish.pts} worker-min pts
                  </small>
                </div>
              </div>
              <div style={{ textAlign: "right" }}>
                <small style={{ fontFamily: "var(--mono)", fontSize: 10 }}>PICKUP IN</small>
                <strong
                  style={{
                    fontFamily: "var(--display)",
                    fontSize: 28,
                    color: "#111111",
                    lineHeight: 1,
                  }}
                >
                  00:{String(secsLeft).padStart(2, "0")}
                </strong>
              </div>
            </div>

            {/* Animated Queue-Bypass Conveyor */}
            <div
              style={{
                background: "#EFE9DD",
                border: "1.5px solid #111111",
                borderRadius: 14,
                padding: "10px 14px",
                overflow: "hidden",
              }}
            >
              <div className="row between" style={{ fontSize: 11, fontFamily: "var(--mono)", marginBottom: 8 }}>
                <span>{stageNames[stageIdx]}</span>
                <span style={{ color: "#107442", fontWeight: 700 }}>QUEUE BYPASSED</span>
              </div>
              <div
                style={{
                  position: "relative",
                  height: 10,
                  background: "#D9D1C1",
                  borderRadius: 999,
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    width: `${((stageIdx + 1) / 4) * 100}%`,
                    height: "100%",
                    background: "#FF3D14",
                    transition: "width 0.45s cubic-bezier(0.22, 1, 0.36, 1)",
                  }}
                />
                <div
                  className="track-runner"
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "22%",
                    height: "100%",
                    background: "rgba(255, 212, 38, 0.7)",
                    borderRadius: 999,
                  }}
                />
              </div>
            </div>

            {/* Signature Live Ready Banner */}
            <div
              className="oven-card"
              style={{
                background: "#107442",
                color: "#F8F4EC",
                border: "2px solid #111111",
              }}
            >
              <div className="row between">
                <span className="mono row" style={{ gap: 6, color: "#FFD426" }}>
                  <Flame size={14} /> QLESS FAST-TRACK
                </span>
                <span className="mono row" style={{ gap: 6 }}>
                  <QrCode size={14} /> {dish.token} READY
                </span>
              </div>
              <div className="big-num" style={{ color: "#F8F4EC" }}>
                0 MIN WAIT
              </div>
              <span className="mono" style={{ display: "block", color: "#EFE9DD" }}>
                WALK-IN LINE ELIMINATED · SCAN QR AT COUNTER
              </span>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}

export function SupportPage() {
  const { user, message } = useApp();
  const { run, busy } = useAction();
  const { data: tickets, refetch } = useData<Ticket[]>("/support/tickets");

  const [category, setCategory] = useState<Ticket["category"]>("order");
  const [token, setToken] = useState(
    () => new URLSearchParams(window.location.search).get("token") ?? "",
  );
  const [subject, setSubject] = useState("");
  const [description, setDescription] = useState("");

  const submit = (e: FormEvent) => {
    e.preventDefault();
    run(async () => {
      await api("/support/tickets", {
        category,
        subject,
        description,
        ...(token.trim() ? { token: token.trim().toUpperCase() } : {}),
      });
      setSubject("");
      setDescription("");
      setToken("");
      message("Support ticket submitted.");
      refetch();
    });
  };

  return (
    <div className="two">
      <div className="panel">
        <h2 className="row">
          <LifeBuoy size={20} /> Support &amp; Issue Reporting
        </h2>
        <p className="muted">
          Report missing items, refund delays, or pickup issues. Tickets are
          logged with your campus account and reviewed by campus administrators.
        </p>
        {!user ? (
          <p>
            <Link className="btn" to="/signin">
              Sign in to submit a ticket
            </Link>
          </p>
        ) : (
          <form onSubmit={submit}>
            <label>
              Category
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as Ticket["category"])}
              >
                <option value="order">Order / Preparation Issue</option>
                <option value="refund">Refund Status</option>
                <option value="account">Account / PIN Recovery</option>
                <option value="other">Other</option>
              </select>
            </label>
            <label>
              Order Token (optional)
              <input
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="e.g. CB-042"
              />
            </label>
            <label>
              Subject
              <input
                required
                minLength={3}
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Brief summary"
              />
            </label>
            <label>
              Details
              <textarea
                required
                minLength={5}
                rows={4}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Describe what happened..."
              />
            </label>
            <button className="btn" disabled={busy}>
              Submit Ticket
            </button>
          </form>
        )}
      </div>

      <div className="panel">
        <h3>Your Support Tickets</h3>
        {!tickets?.length ? (
          <p className="muted">No support tickets submitted yet.</p>
        ) : (
          <div className="stack">
            {tickets.map((t) => (
              <div key={t._id} className="card">
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <strong>{t.subject}</strong>
                  <span className="pill">{t.status}</span>
                </div>
                <small className="muted">
                  {t.category} {t.token ? `· Token ${t.token}` : ""} ·{" "}
                  {new Date(t.createdAt).toLocaleString()}
                </small>
                <p>{t.description}</p>
                {t.resolution && (
                  <p>
                    <strong>Resolution:</strong> {t.resolution}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function LegalPage() {
  return (
    <div className="panel stack" style={{ maxWidth: 820, margin: "0 auto" }}>
      <h2 className="row">
        <FileText size={20} /> Privacy, Terms &amp; Refund Policy
      </h2>
      <section>
        <h3>1. Privacy Notice &amp; Data Minimisation</h3>
        <p>
          QLess stores account contact details, registration numbers, password
          and PIN hashes, and authenticator settings. Session records include
          your device and IP address. Sessions last eight hours and expired
          records are cleared during hourly maintenance.
        </p>
        <p>
          Shop staff use order details to prepare food. Public boards show
          only shop names and ready tokens. Campus administrators can review
          accounts, transactions and support requests. Keep passwords, PINs
          and verification codes out of tickets.
        </p>
        <p>
          Account, order, payment and support records have no automatic expiry.
          You can <Link to="/security">request deletion in Security</Link> and
          withdraw before review starts. Your campus may retain records for
          unresolved refunds, financial reconciliation or audit.
        </p>
      </section>
      <section>
        <h3>2. Terms of Service</h3>
        <p>
          Each checkout belongs to one campus shop and reserves preparation
          capacity for a 10-minute pickup deadline. Customers cannot cancel
          confirmed orders directly; authorized shop staff may cancel Accepted
          or Preparing orders with a documented reason.
        </p>
      </section>
      <section>
        <h3>3. Refund &amp; Expiry Policy</h3>
        <p>
          If an item sells out after order acceptance, only the unfulfilled
          quantity is refunded at the original price while preserving remaining
          items and your token. Uncollected READY orders expire 10 minutes after
          the later of Ready time and booked pickup deadline without refund.
        </p>
      </section>
    </div>
  );
}

export function SecurityPage() {
  const { user, message } = useApp();
  const { run, busy } = useAction();
  const { data: sessions, refetch } = useData<SessionInfo[]>("/auth/sessions");
  const [mfaSetup, setMfaSetup] = useState<Enrollment>();

  if (!user) {
    return (
      <div className="panel">
        <p>Please sign in to manage your active sessions and security settings.</p>
        <Link className="btn" to="/signin">
          Sign in
        </Link>
      </div>
    );
  }

  const revoke = (sid: string) =>
    run(async () => {
      await api(`/auth/sessions/${sid}`, undefined, "DELETE");
      message("Session revoked.");
      refetch();
    });

  const submitMfa = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fields = new FormData(e.currentTarget);
    run(async () => {
      if (!mfaSetup) {
        setMfaSetup(await api<Enrollment>("/auth/mfa/setup", {password:fields.get("password")}));
        return;
      }
      await api("/auth/mfa/verify", {code:fields.get("mfaCode")});
      window.location.replace("/profile");
    });
  };

  return (
    <div className="two">
      <div className="panel stack">
        <h2 className="row">
          <ShieldCheck size={20} /> Active Sessions
        </h2>
        <p className="muted">
          Revoke any unfamiliar device session immediately.
        </p>
        {!sessions?.length ? (
          <p className="muted">No tracked sessions found for this login.</p>
        ) : (
          sessions.map((s) => (
            <div
              key={s._id}
              className="card row"
              style={{ justifyContent: "space-between" }}
            >
              <div>
                <strong>{s.device.slice(0, 48)}</strong>
                <small className="muted" style={{ display: "block" }}>
                  IP: {s.ip} · Last active {new Date(s.lastSeen).toLocaleTimeString()}
                </small>
              </div>
              <button
                className="btn dark"
                disabled={busy}
                onClick={() => revoke(s._id)}
              >
                <Trash2 size={14} /> Revoke
              </button>
            </div>
          ))
        )}
      </div>

      <div className="panel stack">
        <h2 className="row">
          <KeyRound size={20} /> Multi-Factor Authentication (MFA)
        </h2>
        {user.mfaEnabled ? <p>Authenticator enabled. Use a fresh six-digit code each time you sign in.</p> : (
          <form key={mfaSetup ? "verify" : "setup"} onSubmit={submitMfa} className="stack">
            <p>Required for administrators. Enabling this signs out your other devices.</p>
            {mfaSetup ? <Authenticator setup={mfaSetup} /> :
              <label>Confirm password
                <input required name="password" type="password" autoComplete="current-password" />
              </label>}
            <button className="btn" disabled={busy}>
              {mfaSetup ? "Verify and enable MFA" : "Set up authenticator"}
            </button>
          </form>
        )}
      </div>
      <DeletionPanel />
    </div>
  );
}

export function AdminGovernancePanel() {
  const { message } = useApp();
  const { run, busy } = useAction();
  const { data: recon, refetch: refetchRecon } = useData<{
    events: Array<{
      _id: string;
      eventId: string;
      provider: string;
      amount: number;
      state: string;
      matched: boolean;
      resolved?: boolean;
    }>;
    unmatchedCount: number;
  }>("/admin/reconciliation");
  const { data: tenants, refetch: refetchTenants } = useData<
    Array<{ _id: string; name: string; slug: string; status: string; walletEnabled: boolean }>
  >("/tenants");
  const { data: tickets, refetch: refetchTickets } = useData<Ticket[]>(
    "/support/tickets",
  );
  const { data: metrics } = useData<{
    requests: number;
    serverErrors: number;
    avgLatencyMs: number;
    uptimeSeconds: number;
  }>("/health/metrics");

  const [tenantName, setTenantName] = useState("");
  const [tenantSlug, setTenantSlug] = useState("");
  const [tenantDomain, setTenantDomain] = useState("");

  return (
    <div className="stack" style={{ marginTop: 24 }}>
      <details>
        <summary>
          Payment Reconciliation ({recon?.unmatchedCount ?? 0} unmatched)
        </summary>
        {!recon?.events?.length ? (
          <p className="muted">No provider webhook events recorded yet.</p>
        ) : (
          recon.events.map((ev) => (
            <div
              key={ev._id}
              className="card row"
              style={{ justifyContent: "space-between" }}
            >
              <span>
                <strong>{ev.provider}</strong> · {ev.eventId} · ₹
                {(ev.amount / 100).toFixed(2)} · {ev.state} (
                {ev.matched ? "Matched" : ev.resolved ? "Resolved" : "Unmatched"})
              </span>
              {!ev.matched && !ev.resolved && (
                <button
                  className="btn dark"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      await api(`/admin/reconciliation/${ev._id}/resolve`, {
                        note: "Reviewed and reconciled by campus admin",
                      });
                      message("Event marked resolved");
                      refetchRecon();
                    })
                  }
                >
                  Resolve
                </button>
              )}
            </div>
          ))
        )}
      </details>

      <details>
        <summary>Multi-University Tenants ({tenants?.length ?? 1})</summary>
        <div className="stack">
          {(tenants || []).map((t) => (
            <div key={t._id} className="card">
              <strong>{t.name}</strong> (<code>{t.slug}</code>) · {t.status} · Wallet{" "}
              {t.walletEnabled ? "Enabled" : "Disabled"}
            </div>
          ))}
          <form
            className="narrow"
            onSubmit={(e) => {
              e.preventDefault();
              run(async () => {
                await api("/tenants", {
                  name: tenantName,
                  slug: tenantSlug,
                  allowedDomains: [tenantDomain],
                  walletEnabled: false,
                });
                setTenantName("");
                setTenantSlug("");
                setTenantDomain("");
                message("University tenant created");
                refetchTenants();
              });
            }}
          >
            <label>
              University Name
              <input
                required
                value={tenantName}
                onChange={(e) => setTenantName(e.target.value)}
                placeholder="North Campus Tech"
              />
            </label>
            <label>
              Tenant Slug
              <input
                required
                pattern="[a-z0-9-]{2,32}"
                value={tenantSlug}
                onChange={(e) => setTenantSlug(e.target.value)}
                placeholder="north-campus"
              />
            </label>
            <label>
              Allowed Email Domain
              <input
                required
                value={tenantDomain}
                onChange={(e) => setTenantDomain(e.target.value)}
                placeholder="north.edu"
              />
            </label>
            <button className="btn" disabled={busy}>
              Add University Tenant
            </button>
          </form>
        </div>
      </details>

      <DeletionQueue />
      <details>
        <summary>Support Tickets ({tickets?.length ?? 0})</summary>
        {!tickets?.length ? (
          <p className="muted">No support tickets.</p>
        ) : (
          tickets.map((t) => (
            <div
              key={t._id}
              className="card row"
              style={{ justifyContent: "space-between" }}
            >
              <div>
                <strong>{t.subject}</strong> ({t.status})
                <small className="muted" style={{ display: "block" }}>
                  {t.description}
                </small>
              </div>
              {t.status !== "resolved" && (
                <button
                  className="btn dark"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      await api(
                        `/support/tickets/${t._id}`,
                        { status: "resolved", resolution: "Resolved by admin" },
                        "PATCH",
                      );
                      message("Ticket resolved");
                      refetchTickets();
                    })
                  }
                >
                  Mark Resolved
                </button>
              )}
            </div>
          ))
        )}
      </details>

      {metrics && (
        <p className="muted">
          API Metrics: {metrics.requests} requests · {metrics.serverErrors} 5xx · avg{" "}
          {metrics.avgLatencyMs}ms · uptime {metrics.uptimeSeconds}s
        </p>
      )}
    </div>
  );
}
