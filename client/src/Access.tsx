import { useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Link } from "react-router-dom";
import { AlertTriangle, Clock3, ShieldCheck, XCircle } from "lucide-react";
import { api, cache, useAction, useApp, useData } from "./common";

export type Enrollment = { secret: string; email: string };
export function Authenticator({ setup }: { setup?: Enrollment }) {
  return (
    <div className="stack">
      {setup && (
        <>
          <p>
            Scan this QR code in your authenticator app within 10 minutes. Keep
            the setup key private.
          </p>
          <QRCodeSVG
            value={`otpauth://totp/QLess:${encodeURIComponent(setup.email)}?secret=${setup.secret}&issuer=QLess&algorithm=SHA1&digits=6&period=30`}
            size={192}
            marginSize={4}
          />
          <details>
            <summary>Enter setup key manually</summary>
            <code style={{ overflowWrap: "anywhere" }}>{setup.secret}</code>
          </details>
        </>
      )}
      <label>
        Authenticator code
        <input
          required
          autoComplete="one-time-code"
          inputMode="numeric"
          name="mfaCode"
          maxLength={6}
          pattern="[0-9]{6}"
          placeholder="6 digits"
        />
      </label>
    </div>
  );
}

export type Invite = {
  _id: string;
  role: string;
  shopName?: string;
  expires: string;
  outgoing: boolean;
  recipientEmail: string;
  status?: "PENDING" | "EXPIRED" | "REVOKED" | "CANCELLED" | "ACCEPTED" | "DECLINED";
};

export function Invitations() {
  const { user, message } = useApp();
  const { run, busy } = useAction();
  const { data, isError } = useData<Invite[]>("/invitations", 15000);
  const [unavailable, setUnavailable] = useState<Record<string, string>>({});

  const respond = (item: Invite, action: string) =>
    run(async () => {
      try {
        const result = await api<{ signIn: boolean }>(
          "/invitations/" + item._id,
          { action },
        );
        if (action === "accept") {
          // Reconnect the socket and refresh permissions after membership changes.
          window.location.replace(
            result.signIn ? "/signin?invited=1" : "/profile",
          );
          return;
        }
        await cache.invalidateQueries({ queryKey: ["/invitations"] });
        message(
          action === "cancel" ? "Invitation cancelled." : "Invitation declined.",
        );
      } catch (err) {
        const reason =
          err instanceof Error
            ? err.message
            : "This invitation expired or was withdrawn.";
        setUnavailable((prev) => ({ ...prev, [item._id]: reason }));
        await cache.invalidateQueries({ queryKey: ["/invitations"] });
        throw err;
      }
    });

  if (isError) return <p role="alert">Couldn’t load staff invitations.</p>;
  if (!data?.length) return null;

  return (
    <section data-testid="staff-invitations">
      <h3>Staff invitations</h3>
      {data.map((item) => {
        const isExpired =
          item.status === "EXPIRED" ||
          new Date(item.expires).getTime() <= Date.now();
        const isRevoked =
          item.status === "REVOKED" || item.status === "CANCELLED";
        const serverUnavailableMsg = unavailable[item._id];
        const isBlocked = isExpired || isRevoked || !!serverUnavailableMsg;

        const stateLabel = isRevoked
          ? "Revoked"
          : isExpired
            ? "Expired"
            : serverUnavailableMsg
              ? "Unavailable"
              : "Pending";

        return (
          <article
            key={item._id}
            className="card stack"
            data-testid={`invite-card-${item._id}`}
          >
            <div className="row between">
              <strong>
                {item.outgoing
                  ? "Sent to " + item.recipientEmail
                  : "Invitation to join"}{" "}
                · {item.role}
              </strong>
              <span
                className="pill row"
                style={{ gap: 6 }}
                data-testid={`invite-status-${item._id}`}
              >
                {isRevoked ? (
                  <XCircle size={14} aria-hidden="true" />
                ) : isExpired || serverUnavailableMsg ? (
                  <AlertTriangle size={14} aria-hidden="true" />
                ) : (
                  <Clock3 size={14} aria-hidden="true" />
                )}
                <span>{stateLabel}</span>
              </span>
            </div>

            <span>{item.shopName ?? "Campus access"}</span>
            <small>
              {isExpired ? "Expired" : "Expires"}{" "}
              {new Date(item.expires).toLocaleString()}
            </small>

            {isBlocked && (
              <p
                role="alert"
                className="warning row"
                style={{ gap: 6 }}
                data-testid={`invite-alert-${item._id}`}
              >
                <AlertTriangle size={15} aria-hidden="true" />
                <span>
                  {serverUnavailableMsg ??
                    (isRevoked
                      ? "This invitation was revoked or withdrawn. Contact your shop owner or campus admin if you still need access."
                      : "This invitation has expired. Ask your shop owner or campus admin to send a new invitation.")}
                </span>
              </p>
            )}

            {!isBlocked &&
              (item.outgoing ? (
                <button
                  className="link"
                  disabled={busy}
                  onClick={() => respond(item, "cancel")}
                  data-testid={`invite-cancel-${item._id}`}
                >
                  Cancel invitation
                </button>
              ) : (
                <>
                  {["admin", "counter"].includes(item.role) && (
                    <small className="row" style={{ gap: 6 }}>
                      <ShieldCheck size={14} aria-hidden="true" />
                      After accepting, sign in again to access the dashboard.
                    </small>
                  )}
                  <div className="tabs">
                    {item.role === "admin" && !user?.mfaEnabled ? (
                      <Link className="btn" to="/security">
                        Set up MFA to accept
                      </Link>
                    ) : (
                      <button
                        className="btn"
                        disabled={busy}
                        onClick={() => respond(item, "accept")}
                        data-testid={`invite-accept-${item._id}`}
                      >
                        Accept
                      </button>
                    )}
                    <button
                      className="link"
                      disabled={busy}
                      onClick={() => respond(item, "decline")}
                      data-testid={`invite-decline-${item._id}`}
                    >
                      Decline
                    </button>
                  </div>
                </>
              ))}
          </article>
        );
      })}
    </section>
  );
}
