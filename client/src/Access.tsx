import { QRCodeSVG } from "qrcode.react";
import { Link } from "react-router-dom";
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

type Invite = {
  _id: string;
  role: string;
  shopName?: string;
  expires: string;
  outgoing: boolean;
  recipientEmail: string;
};

export function Invitations() {
  const { user, message } = useApp();
  const { run, busy } = useAction();
  const { data, isError } = useData<Invite[]>("/invitations", 15000);
  const respond = (item: Invite, action: string) =>
    run(async () => {
      const result = await api<{ signIn: boolean }>(
        "/invitations/" + item._id,
        { action },
      );
      if (action === "accept") {
        // Reconnect the socket and refresh permissions after membership changes.
        window.location.replace(result.signIn ? "/signin" : "/profile");
        return;
      }
      await cache.invalidateQueries({ queryKey: ["/invitations"] });
      message(
        action === "cancel" ? "Invitation cancelled." : "Invitation declined.",
      );
    });
  if (isError) return <p role="alert">Couldn’t load staff invitations.</p>;
  if (!data?.length) return null;
  return (
    <section>
      <h3>Staff invitations</h3>
      {data.map((item) => (
        <article key={item._id} className="card stack">
          <strong>
            {item.outgoing
              ? "Sent to " + item.recipientEmail
              : "Invitation to join"}{" "}
            · {item.role}
          </strong>
          <span>{item.shopName ?? "Campus access"}</span>
          <small>Expires {new Date(item.expires).toLocaleString()}</small>
          {item.outgoing ? (
            <button
              className="link"
              disabled={busy}
              onClick={() => respond(item, "cancel")}
            >
              Cancel invitation
            </button>
          ) : (
            <>
              {["admin", "counter"].includes(item.role) && (
                <small>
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
                  >
                    Accept
                  </button>
                )}
                <button
                  className="link"
                  disabled={busy}
                  onClick={() => respond(item, "decline")}
                >
                  Decline
                </button>
              </div>
            </>
          )}
        </article>
      ))}
    </section>
  );
}
