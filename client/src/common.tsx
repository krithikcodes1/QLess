import { useState, useEffect, createContext, useContext } from "react";
import { Link } from "react-router-dom";
import { QueryClient, useQuery } from "@tanstack/react-query";
import { dishes, type MenuItem, type Order, type Shop } from "@qless/shared";
import { Minus, Plus } from "lucide-react";
export const cache = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: 5000 } },
});
export const money = (n: number) =>
  "₹" + (n / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 });
export const time = (n: number) =>
  new Date(n).toLocaleTimeString("en-US", {
    timeZone: "Asia/Kolkata",
    hour: "numeric",
    minute: "2-digit",
  });
export type Store = Pick<
  Shop,
  "name" | "_id" | "code" | "paused" | "openMinute" | "closeMinute"
>;
export type Slot = {
  deadline: number;
  remaining: number;
  effective: number;
  used: number;
  reserved: number;
  carry: number;
  excess: number;
  base: number;
};
export type Receipt = Order & { pickupCode: string; estimatedReadyAt?: number };
export type Wallet = {
  balancePaise: number;
  studentQr: string;
  pending: { _id: string; amount: number }[];
  ledger: { at: number; delta: number; kind: string; _id: string }[];
};
export type Person = {
  id: string;
  email: string;
  registerNo?: string;
  role: string;
  mfaEnabled: boolean;
  shops: (Store & { role: string })[];
};
export type Line = MenuItem & { quantity: number };
export const ctx = createContext<{
  user?: Person;
  simulator: boolean;
  demo: boolean;
  localEmail: boolean;
  staging: boolean;
  domain: string;
  cart: Line[];
  setCart: (c: Line[]) => void;
  online: boolean;
  shops: Store[];
  logout: () => void;
  message: (s: string) => void;
}>(null!);
export const useApp = () => useContext(ctx);
const messages: Record<string, string> = {
  RESEND_TEST_RECIPIENT_ONLY: "Use the email linked to your Resend account for this local test.",
  COLLEGE_EMAIL_REQUIRED: "Use your college email address to register.",
  INVALID_OR_EXPIRED_CODE: "Check the six digits or request a new code.",
  WAIT_30_SECONDS: "Wait 30 seconds before requesting another code.",
  CAMPUS_EMAIL_UNAVAILABLE: "We couldn't send your email. Please try again later.",
  SMS_DELIVERY_UNAVAILABLE: "We couldn't send your text. Please try again later.",
  MFA_CODE_USED: "Wait for a new authenticator code, then try again.",
  INVALID_MFA_CODE: "Check your authenticator code and device time.",
  MFA_SETUP_EXPIRED: "Setup expired. Restart enrollment to get a new QR code.",
  MFA_REENROLLMENT_REQUIRED: "Contact your campus administrator to migrate your authenticator.",
  REQUEST_UNAVAILABLE: "This request has changed. Refresh to see its status.",
  INVITATION_PENDING: "An invitation is already pending. Manage it in Profile.",
  INVITATION_UNAVAILABLE: "This invitation expired or was withdrawn.",
  ENABLE_MFA_FIRST: "Set up your authenticator in Security before accepting.",
  USER_NOT_FOUND: "No eligible account found on this campus.",
  BAD_PIN: "Incorrect PIN. Check and try again.",
  PIN_LOCKED: "Too many attempts. Try again in five minutes.",
  SLOT_UNAVAILABLE: "That time just filled up. Choose a new pickup time.",
  BAD_CREDENTIALS: "Check your email and password.",
  INSUFFICIENT_FUNDS: "Top up your wallet to continue.",
  PRICE_CHANGED: "Prices changed. Review your cart again.",
  DUPLICATE: "This entry already exists.",
  INVALID_INPUT: "Check your entries and try again.",
  ITEM_UNAVAILABLE: "An item is no longer available. Check your cart.",
  INVALID_PICKUP: "That code doesn’t match the order.",
  SHOP_PAUSED: "This kitchen has paused orders.",
  REGISTER_NO_EXISTS: "This register number is already registered.",
  EMAIL_EXISTS: "An account with this email already exists.",
};
export async function api<T = unknown>(
  path: string,
  body?: unknown,
  method = body ? "POST" : "GET",
  key?: string,
  tracking?: string,
): Promise<T> {
  const r = await fetch("/api" + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(key ? { "Idempotency-Key": key } : {}),
      ...(tracking ? { "X-Tracking-Key": tracking } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => null);
  if (!r.ok)
    throw new Error(
      messages[data?.code] ??
        data?.code?.replaceAll("_", " ").toLowerCase() ??
        "Request failed (" + r.status + ")",
    );
  return data;
}
export function useData<T>(path: string, poll = 0) {
  return useQuery({
    queryKey: [path],
    queryFn: () => api<T>(path),
    enabled: !!path,
    refetchInterval: poll || false,
  });
}
export function useAction() {
  const { message } = useApp();
  const [busy, set] = useState(false);
  return {
    busy,
    run: async (fn: () => Promise<unknown>) => {
      if (busy) return;
      set(true);
      try {
        await fn();
      } catch (e) {
        message((e as Error).message);
      } finally {
        set(false);
      }
    },
  };
}
export function useClock() {
  const [now, set] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => set(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}
export function Logo() {
  return (
    <Link to="/" className="logo" aria-label="QLess home">
      <svg viewBox="0 0 49 40" fill="none" aria-hidden="true">
        <path
          d="M9 10H21M3 19H17M7 28H19"
          stroke="currentColor"
          strokeWidth="4.7"
          strokeLinecap="round"
        />
        <ellipse
          cx="28"
          cy="19"
          rx="13.6"
          ry="13.2"
          stroke="currentColor"
          strokeWidth="8"
        />
        <path d="m27 22 10 15h10L35 22Z" fill="currentColor" />
      </svg>
      QLess
    </Link>
  );
}
export function Photo({ index, image }: { index: number; image?: string }) {
  if (image)
    return (
      <img
        className="photo"
        src={image}
        alt=""
        style={{ objectFit: "cover" }}
      />
    );
  if (index < 0)
    return (
      <div
        className="photo"
        style={{
          background: "var(--accent)",
          display: "grid",
          placeItems: "center",
          color: "white",
        }}
      >
        Q
      </div>
    );
  const n = index - 1;
  return (
    <div
      className={"photo " + (index <= 0 ? "burg" : "")}
      role="img"
      aria-label={dishes[index]?.[0] ?? "Menu item"}
      style={
        index > 0
          ? {
              backgroundPosition:
                (n % 3) * 50 + "% " + Math.floor(n / 3) * 50 + "%",
            }
          : {}
      }
    />
  );
}
export const foodIndex = (name: string) =>
  dishes.findIndex((x) => x[0] === name);
export function Quantity({
  value,
  change,
}: {
  value: number;
  change: (q: number) => void;
}) {
  return (
    <div className="qty">
      <button
        aria-label="Decrease quantity"
        disabled={!value}
        onClick={() => change(value - 1)}
      >
        <Minus size={16} />
      </button>
      {value}
      <button
        aria-label="Increase quantity"
        disabled={value >= 50}
        onClick={() => change(value + 1)}
      >
        <Plus size={16} />
      </button>
    </div>
  );
}
export function Empty({ text, link = true }: { text: string; link?: boolean }) {
  return (
    <div className="empty">
      <h3>{text}</h3>
      {link && (
        <Link className="btn" to="/shops">
          Explore shops
        </Link>
      )}
    </div>
  );
}
