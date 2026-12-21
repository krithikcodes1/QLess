import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, Navigate } from "react-router-dom";
import {
  AlertTriangle,
  CheckCircle2,
  Clock3,
  LifeBuoy,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Smartphone,
  XCircle,
} from "lucide-react";
import { api, money, time, useApp, type Line, type Slot } from "./common";

export type UpiRecoveryState =
  | "PENDING"
  | "FAILED"
  | "CONFIRMED"
  | "REFUND_PENDING";

export type PersistedUpiIntent = {
  intentId: string;
  shopId: string;
  shopName: string;
  deadline: number;
  amountPaise: number;
  holdExpiresAt: number | null;
  idempotencyKey: string;
};

export type UpiIntentRecovery = {
  intentId: string;
  state: UpiRecoveryState;
  amountPaise: number;
  holdExpiresAt?: number | null;
  reason?: string;
  order?: {
    _id: string;
    token: string;
    deadline: number;
    status?: string;
  };
  refundReference?: string;
};

export type IssueReportPayload = {
  category: "order" | "refund" | "other";
  subject: string;
  description: string;
  token?: string;
  orderId?: string;
  intentId: string;
};

export type DirectUpiCheckoutProps = {
  shop: { _id: string; name: string };
  cart: Line[];
  slots: Slot[];
  selectedDeadline: number;
  onSelectDeadline: (deadline: number) => void;
  holdExpiresAt: number | null;
  pin: string;
  onPinChange: (pin: string) => void;
  onStartUpiCheckout: (payload: {
    shopId: string;
    deadline: number;
    pin: string;
    idempotencyKey: string;
  }) => Promise<void>;
  online?: boolean;
  onRefreshHold?: () => void;
};

export function getUpiIntentStorageKey(userId: string): string {
  return `qless.directUpiIntent.${userId}`;
}

export function loadPersistedUpiIntent(userId: string): PersistedUpiIntent | null {
  try {
    const raw = localStorage.getItem(getUpiIntentStorageKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedUpiIntent>;
    if (!parsed.intentId || !parsed.shopId) return null;
    return parsed as PersistedUpiIntent;
  } catch {
    return null;
  }
}

export function savePersistedUpiIntent(
  userId: string,
  intent: PersistedUpiIntent,
): void {
  localStorage.setItem(getUpiIntentStorageKey(userId), JSON.stringify(intent));
}

export function clearPersistedUpiIntent(userId: string): void {
  localStorage.removeItem(getUpiIntentStorageKey(userId));
}

export function formatHoldCountdown(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function DirectUpiCheckout({
  shop,
  cart,
  slots,
  selectedDeadline,
  onSelectDeadline,
  holdExpiresAt,
  pin,
  onPinChange,
  onStartUpiCheckout,
  online = true,
  onRefreshHold,
}: DirectUpiCheckoutProps) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const inFlightRef = useRef(false);

  // Tick every second while an active hold countdown is present
  useEffect(() => {
    if (!holdExpiresAt) return;
    setNow(Date.now());
    const id = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => clearInterval(id);
  }, [holdExpiresAt]);

  const singleShopValid =
    cart.length > 0 && cart.every((line) => line.shopId === shop._id);

  const totalPaise = useMemo(
    () => cart.reduce((sum, line) => sum + line.pricePaise * line.quantity, 0),
    [cart],
  );

  const idempotencyKey = useMemo(
    () =>
      `upi_${shop._id}_${selectedDeadline}_${cart.map((c) => `${c._id}:${c.quantity}`).join(",")}`,
    [shop._id, selectedDeadline, cart],
  );

  const remainingMs = holdExpiresAt ? Math.max(0, holdExpiresAt - now) : 0;
  const holdExpired = holdExpiresAt !== null && remainingMs <= 0;
  const slotValid = slots.some((s) => s.deadline === selectedDeadline);

  const canPay =
    singleShopValid &&
    slotValid &&
    !holdExpired &&
    pin.length === 4 &&
    online &&
    !submitting;

  async function handleUpiTrigger() {
    if (!canPay || submitting || inFlightRef.current) return;
    inFlightRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      await onStartUpiCheckout({
        shopId: shop._id,
        deadline: selectedDeadline,
        pin,
        idempotencyKey,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not start UPI checkout");
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <section
      className="two"
      aria-label="Direct UPI Checkout"
      data-testid="direct-upi-checkout"
    >
      <div className="panel">
        <div className="row between" style={{ marginBottom: 12 }}>
          <span className="label">Direct UPI · Single Shop</span>
          <span className="pill">{shop.name}</span>
        </div>

        <h2>Order Summary</h2>

        {!singleShopValid ? (
          <p role="alert" style={{ color: "var(--red-text)" }}>
            Cart items must belong to {shop.name} only.
          </p>
        ) : (
          <div>
            {cart.map((line) => (
              <div className="row between foodline" key={line._id}>
                <span>
                  {line.quantity} × {line.name}
                </span>
                <b>{money(line.pricePaise * line.quantity)}</b>
              </div>
            ))}

            <div
              className="row between"
              style={{
                marginTop: 16,
                paddingTop: 14,
                borderTop: "2px solid var(--line)",
              }}
            >
              <strong>Final Amount</strong>
              <strong
                data-testid="final-amount"
                style={{ fontSize: "1.35rem", fontWeight: 800 }}
              >
                {money(totalPaise)}
              </strong>
            </div>
          </div>
        )}
      </div>

      <div className="panel">
        <h3>Pickup Slot &amp; Hold</h3>

        <div className="slotgrid">
          {slots.map((slot) => (
            <button
              key={slot.deadline}
              type="button"
              disabled={submitting}
              className={
                "choice " + (selectedDeadline === slot.deadline ? "selected" : "")
              }
              onClick={() => onSelectDeadline(slot.deadline)}
            >
              {time(slot.deadline)}
            </button>
          ))}
        </div>

        {holdExpiresAt !== null && (
          <div
            className="oven-card"
            data-testid="hold-countdown-card"
            role={holdExpired ? "alert" : "status"}
            aria-live="polite"
            style={{
              background: holdExpired ? "#EFE9DD" : "var(--accent)",
              color: "#111111",
            }}
          >
            <div className="row between">
              <span className="mono row" style={{ gap: 6 }}>
                {holdExpired ? (
                  <AlertTriangle size={14} aria-hidden="true" />
                ) : (
                  <Clock3 size={14} aria-hidden="true" />
                )}
                {holdExpired ? "HOLD EXPIRED" : "SLOT HOLD EXPIRES IN"}
              </span>
              <span className="mono">
                <ShieldCheck size={14} aria-hidden="true" />
              </span>
            </div>
            <div className="big-num" data-testid="hold-countdown">
              {formatHoldCountdown(remainingMs)}
            </div>
            <span className="mono">
              {holdExpired
                ? "Select a slot again to reserve capacity"
                : "Complete UPI payment before timer reaches 00:00"}
            </span>
            {holdExpired && onRefreshHold && (
              <button
                type="button"
                className="link"
                onClick={onRefreshHold}
                data-testid="refresh-hold-button"
                style={{ marginTop: 8 }}
              >
                <RefreshCw size={14} aria-hidden="true" /> Reserve fresh slot hold
              </button>
            )}
          </div>
        )}

        <label>
          <span className="row" style={{ gap: 6 }}>
            <Lock size={14} aria-hidden="true" /> Student 4-digit PIN
          </span>
          <input
            type="password"
            inputMode="numeric"
            autoComplete="off"
            maxLength={4}
            placeholder="4 digits"
            value={pin}
            disabled={submitting}
            onChange={(e) => onPinChange(e.target.value.replace(/\D/g, "").slice(0, 4))}
          />
        </label>

        {error && (
          <p role="alert" className="row" style={{ gap: 6, color: "var(--red-text)" }}>
            <XCircle size={16} aria-hidden="true" />
            <span>{error}</span>
          </p>
        )}

        <button
          type="button"
          className="btn wide"
          disabled={!canPay}
          onClick={handleUpiTrigger}
          data-testid="upi-pay-button"
        >
          <Smartphone size={17} aria-hidden="true" />
          {submitting
            ? "Opening UPI checkout…"
            : `Pay via UPI · ${money(totalPaise)}`}
        </button>

        <small className="muted">
          Direct per-order UPI checkout for signed-in students. Wallet funding
          and guest checkout are disabled in this pilot flow.
        </small>
      </div>
    </section>
  );
}

export type DirectUpiRecoveryViewProps = {
  persistedIntent: PersistedUpiIntent;
  recovery: UpiIntentRecovery | null;
  loading: boolean;
  fetchError: string | null;
  onRefreshStatus: () => Promise<void>;
  onRetryCheckout: () => void;
  onClearIntent: () => void;
  onReportIssue: (payload: IssueReportPayload) => Promise<void>;
};

const STATE_META: Record<
  UpiRecoveryState,
  {
    title: string;
    badge: string;
    detail: string;
    role: "status" | "alert";
  }
> = {
  PENDING: {
    title: "Payment pending confirmation",
    badge: "Status: Pending",
    detail:
      "We are confirming your UPI payment with the gateway. Reloading this page preserves your checkout reference.",
    role: "status",
  },
  FAILED: {
    title: "Payment failed",
    badge: "Status: Failed",
    detail:
      "Your UPI payment did not complete and no order was placed. You can retry with a fresh slot hold.",
    role: "alert",
  },
  CONFIRMED: {
    title: "Order confirmed",
    badge: "Status: Confirmed",
    detail:
      "Your UPI payment succeeded and your pickup token is ready for kitchen tracking.",
    role: "status",
  },
  REFUND_PENDING: {
    title: "Refund pending",
    badge: "Status: Refund Pending",
    detail:
      "Your payment was received after the slot closed, so an automatic UPI refund is in progress.",
    role: "status",
  },
};

function StateIcon({ state }: { state: UpiRecoveryState }) {
  switch (state) {
    case "PENDING":
      return <Clock3 size={20} aria-hidden="true" />;
    case "FAILED":
      return <XCircle size={20} aria-hidden="true" />;
    case "CONFIRMED":
      return <CheckCircle2 size={20} aria-hidden="true" />;
    case "REFUND_PENDING":
      return <RotateCcw size={20} aria-hidden="true" />;
  }
}

export function DirectUpiRecoveryView({
  persistedIntent,
  recovery,
  loading,
  fetchError,
  onRefreshStatus,
  onRetryCheckout,
  onClearIntent,
  onReportIssue,
}: DirectUpiRecoveryViewProps) {
  const [refreshing, setRefreshing] = useState(false);
  const [issueOpen, setIssueOpen] = useState(false);
  const [subject, setSubject] = useState("");
  const [description, setDescription] = useState("");
  const [issueBusy, setIssueBusy] = useState(false);
  const [issueError, setIssueError] = useState<string | null>(null);
  const [issueSubmitted, setIssueSubmitted] = useState(false);
  const issueInFlightRef = useRef(false);

  const state: UpiRecoveryState = recovery?.state ?? "PENDING";
  const meta = STATE_META[state];
  const amountPaise = recovery?.amountPaise ?? persistedIntent.amountPaise;

  async function handleRefresh() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await onRefreshStatus();
    } finally {
      setRefreshing(false);
    }
  }

  async function handleIssueSubmit(e: FormEvent) {
    e.preventDefault();
    if (issueBusy || issueInFlightRef.current) return;
    issueInFlightRef.current = true;
    setIssueBusy(true);
    setIssueError(null);
    try {
      await onReportIssue({
        category: state === "REFUND_PENDING" ? "refund" : "order",
        subject: subject.trim(),
        description: description.trim(),
        token: recovery?.order?.token,
        orderId: recovery?.order?._id,
        intentId: persistedIntent.intentId,
      });
      setIssueSubmitted(true);
      setSubject("");
      setDescription("");
    } catch (err) {
      setIssueError(
        err instanceof Error ? err.message : "Could not submit issue report",
      );
    } finally {
      issueInFlightRef.current = false;
      setIssueBusy(false);
    }
  }

  return (
    <section
      className="panel narrow"
      aria-label="Direct UPI Checkout Recovery"
      data-testid="direct-upi-recovery"
    >
      <div className="row between" style={{ marginBottom: 12 }}>
        <span className="label">Direct UPI · {persistedIntent.shopName}</span>
        <span className="pill row" style={{ gap: 6 }} data-testid="recovery-badge">
          <StateIcon state={state} />
          <span>{meta.badge}</span>
        </span>
      </div>

      <div
        role={meta.role}
        aria-live="polite"
        data-testid="recovery-status-banner"
        className="row"
        style={{ gap: 10, alignItems: "flex-start", marginBottom: 12 }}
      >
        <StateIcon state={state} />
        <div>
          <h2 style={{ margin: 0 }}>{meta.title}</h2>
          <p className="muted" style={{ marginTop: 4 }}>
            {recovery?.reason || meta.detail}
          </p>
        </div>
      </div>

      <div className="row between foodline">
        <span>Checkout reference</span>
        <code data-testid="recovery-intent-id">{persistedIntent.intentId}</code>
      </div>
      <div className="row between foodline">
        <span>Amount</span>
        <strong data-testid="recovery-amount">{money(amountPaise)}</strong>
      </div>
      <div className="row between foodline">
        <span>Pickup slot</span>
        <span>{time(recovery?.order?.deadline ?? persistedIntent.deadline)}</span>
      </div>

      {state === "CONFIRMED" && recovery?.order && (
        <div
          className="oven-card"
          data-testid="confirmed-order-card"
          style={{ marginTop: 14, background: "var(--accent)", color: "#111111" }}
        >
          <span className="mono">PICKUP TOKEN</span>
          <div className="big-num" data-testid="confirmed-order-token">
            {recovery.order.token}
          </div>
          <Link
            className="btn dark wide"
            to={`/orders/${recovery.order._id}`}
            data-testid="view-order-link"
          >
            Track live order
          </Link>
        </div>
      )}

      {state === "REFUND_PENDING" && recovery?.refundReference && (
        <div className="row between foodline">
          <span>Refund reference</span>
          <code data-testid="refund-reference">{recovery.refundReference}</code>
        </div>
      )}

      {loading && !recovery && (
        <p className="muted" role="status">
          Restoring checkout status from server…
        </p>
      )}

      {fetchError && (
        <p role="alert" className="row" style={{ gap: 6, color: "var(--red-text)" }}>
          <AlertTriangle size={16} aria-hidden="true" />
          <span>{fetchError}</span>
        </p>
      )}

      <div className="row" style={{ gap: 10, marginTop: 16, flexWrap: "wrap" }}>
        {(state === "PENDING" || state === "REFUND_PENDING") && (
          <button
            type="button"
            className="btn"
            disabled={refreshing}
            onClick={handleRefresh}
            data-testid="upi-refresh-status"
          >
            <RefreshCw size={16} aria-hidden="true" />
            {refreshing ? "Checking status…" : "Refresh status"}
          </button>
        )}

        {state === "FAILED" && (
          <button
            type="button"
            className="btn"
            onClick={onRetryCheckout}
            data-testid="upi-retry-button"
          >
            <RotateCcw size={16} aria-hidden="true" />
            Retry UPI checkout
          </button>
        )}

        {state === "CONFIRMED" && (
          <button
            type="button"
            className="link"
            onClick={onClearIntent}
            data-testid="upi-new-order-button"
          >
            Start another order
          </button>
        )}

        <button
          type="button"
          className="link row"
          style={{ gap: 6 }}
          onClick={() => setIssueOpen((v) => !v)}
          data-testid="report-issue-toggle"
        >
          <LifeBuoy size={16} aria-hidden="true" />
          {recovery?.order?.token
            ? `Report issue for ${recovery.order.token}`
            : "Report checkout issue"}
        </button>
      </div>

      {issueOpen && (
        <form
          onSubmit={handleIssueSubmit}
          data-testid="issue-report-form"
          style={{ marginTop: 16, paddingTop: 14, borderTop: "1px solid var(--line)" }}
        >
          <h3>
            {recovery?.order?.token
              ? `Report issue · Order ${recovery.order.token}`
              : `Report issue · Ref ${persistedIntent.intentId}`}
          </h3>
          {issueSubmitted ? (
            <p
              role="status"
              className="row"
              style={{ gap: 6 }}
              data-testid="issue-submitted-banner"
            >
              <CheckCircle2 size={16} aria-hidden="true" />
              <span>
                Issue reported for{" "}
                {recovery?.order?.token ?? persistedIntent.intentId}.
              </span>
            </p>
          ) : (
            <>
              <label>
                Subject
                <input
                  required
                  minLength={3}
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder="e.g. Payment debited but status stuck"
                  data-testid="issue-subject-input"
                />
              </label>
              <label>
                Details
                <textarea
                  required
                  minLength={5}
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Describe what happened..."
                  data-testid="issue-description-input"
                />
              </label>
              {issueError && (
                <p role="alert" style={{ color: "var(--red-text)" }}>
                  {issueError}
                </p>
              )}
              <button
                type="submit"
                className="btn"
                disabled={issueBusy}
                data-testid="issue-submit-button"
              >
                {issueBusy ? "Submitting…" : "Submit issue report"}
              </button>
            </>
          )}
        </form>
      )}
    </section>
  );
}

/**
 * Role-scoped route wrapper for /upi-checkout:
 * Only signed-in students with a single-shop cart (or a persisted UPI intent) can access this view.
 */
export function StudentDirectUpiRoute() {
  const { user, shops, cart, setCart, online, message } = useApp();
  const [deadline, setDeadline] = useState(0);
  const [pin, setPin] = useState("");
  const [holdExpiresAt, setHoldExpiresAt] = useState<number | null>(
    () => Date.now() + 120_000,
  );
  const [persistedIntent, setPersistedIntent] =
    useState<PersistedUpiIntent | null>(() =>
      user ? loadPersistedUpiIntent(user.id) : null,
    );
  const [recovery, setRecovery] = useState<UpiIntentRecovery | null>(null);
  const [recoveryLoading, setRecoveryLoading] = useState(false);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) {
      setPersistedIntent(null);
      setRecovery(null);
      return;
    }
    setPersistedIntent(loadPersistedUpiIntent(user.id));
  }, [user?.id]);

  const fetchRecovery = useCallback(async () => {
    if (!persistedIntent) return;
    setRecoveryLoading(true);
    setRecoveryError(null);
    try {
      const data = await api<UpiIntentRecovery>(
        `/upi/intents/${encodeURIComponent(persistedIntent.intentId)}`,
      );
      setRecovery(data);
      if (data.state === "CONFIRMED" && cart.length > 0) {
        setCart([]);
      }
    } catch (err) {
      setRecoveryError(
        err instanceof Error ? err.message : "Could not restore checkout status",
      );
    } finally {
      setRecoveryLoading(false);
    }
  }, [persistedIntent, cart.length, setCart]);

  useEffect(() => {
    if (!persistedIntent) return;
    void fetchRecovery();
  }, [persistedIntent?.intentId, fetchRecovery]);

  useEffect(() => {
    if (
      !persistedIntent ||
      (recovery?.state &&
        recovery.state !== "PENDING" &&
        recovery.state !== "REFUND_PENDING")
    ) {
      return;
    }
    const id = setInterval(() => {
      void fetchRecovery();
    }, 3000);
    return () => clearInterval(id);
  }, [persistedIntent, recovery?.state, fetchRecovery]);

  if (!user) return <Navigate to="/signin" replace />;
  if (user.role !== "student" || user.shops.length > 0) {
    return <Navigate to="/" replace />;
  }
  if (!cart.length && !persistedIntent) {
    return <Navigate to="/shops" replace />;
  }

  if (persistedIntent) {
    return (
      <DirectUpiRecoveryView
        persistedIntent={persistedIntent}
        recovery={recovery}
        loading={recoveryLoading}
        fetchError={recoveryError}
        onRefreshStatus={fetchRecovery}
        onRetryCheckout={() => {
          clearPersistedUpiIntent(user.id);
          setPersistedIntent(null);
          setRecovery(null);
          setRecoveryError(null);
          setHoldExpiresAt(Date.now() + 120_000);
        }}
        onClearIntent={() => {
          clearPersistedUpiIntent(user.id);
          setPersistedIntent(null);
          setRecovery(null);
          setRecoveryError(null);
        }}
        onReportIssue={async (payload) => {
          await api("/support/tickets", payload);
          message("Issue report submitted.");
        }}
      />
    );
  }

  const shop = shops.find((s) => s._id === cart[0].shopId) ?? {
    _id: cart[0].shopId,
    name: "Campus Shop",
  };

  const now = Date.now();
  const baseSlot = Math.ceil((now + 600_000) / 600_000) * 600_000;
  const slots: Slot[] = [0, 1, 2].map((i) => ({
    deadline: baseSlot + i * 600_000,
    remaining: 20,
    effective: 48,
    used: 20,
    reserved: 0,
    carry: 0,
    excess: 0,
    base: 48,
  }));

  const activeDeadline = deadline || slots[0].deadline;

  return (
    <DirectUpiCheckout
      shop={shop}
      cart={cart}
      slots={slots}
      selectedDeadline={activeDeadline}
      onSelectDeadline={(d) => {
        setDeadline(d);
        setHoldExpiresAt(Date.now() + 120_000);
      }}
      onRefreshHold={() => setHoldExpiresAt(Date.now() + 120_000)}
      holdExpiresAt={holdExpiresAt}
      pin={pin}
      onPinChange={setPin}
      online={online}
      onStartUpiCheckout={async ({ shopId, deadline: slotDeadline, pin: p, idempotencyKey }) => {
        const res = await api<UpiIntentRecovery>(
          `/shops/${encodeURIComponent(shopId)}/upi-intents`,
          {
            items: cart.map((c) => ({ itemId: c._id, quantity: c.quantity })),
            deadline: slotDeadline,
            pin: p,
          },
          "POST",
          idempotencyKey,
        );
        const amountPaise =
          res.amountPaise ??
          cart.reduce((sum, line) => sum + line.pricePaise * line.quantity, 0);
        const nextIntent: PersistedUpiIntent = {
          intentId: res.intentId,
          shopId,
          shopName: shop.name,
          deadline: slotDeadline,
          amountPaise,
          holdExpiresAt: res.holdExpiresAt ?? holdExpiresAt,
          idempotencyKey,
        };
        savePersistedUpiIntent(user.id, nextIntent);
        setPersistedIntent(nextIntent);
        setRecovery(res);
        setPin("");
        message("Hosted UPI checkout started for " + shop.name);
      }}
    />
  );
}
