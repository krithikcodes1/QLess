import { useState } from "react";
import type { MenuItem } from "@qless/shared";
import { api, useApp, useData, money, type Slot } from "./common";
import { Editor } from "./Adjust";
import { Link } from "react-router-dom";
import { QRCodeSVG } from "qrcode.react";

type Account = {
  _id: string;
  email: string;
  registerNo?: string;
  role: string;
};
type Summary = {
  id: string;
  name: string;
  suspended: boolean;
  next?: Slot;
  orders: number;
  net: number;
  refunded: number;
  refused: number;
  holds: number;
  active: number;
  onTime: number | null;
  meanWait: number | null;
  peak: number | null;
  top: [string, number][];
  refunds: {
    id: string;
    orderId: string;
    token: string;
    amount: number;
    reason: string;
    state: string;
  }[];
};
type Report = {
  data: Summary[];
  auditTrail: {
    _id: string;
    shopId: string;
    actor: string;
    action: string;
    at: number;
  }[];
  counts: {
    at: number;
    actor: string;
    count: { counted: number; expected: number; difference: number };
  }[];
  outstanding: number;
  variance: number;
  handling: number | null;
  wait: number | null;
  cash: number;
  online: number;
};
const seconds = (n: number | null) =>
  n === null ? "No samples" : Math.round(n / 1000) + " s";
function Metrics({ values }: { values: Record<string, string | number> }) {
  return (
    <div className="metrics">
      {Object.entries(values).map(([k, v]) => (
        <div key={k}>
          {k}
          <b>{v}</b>
        </div>
      ))}
    </div>
  );
}
export function Reports({ base }: { base?: string }) {
  const [days, set] = useState(1);
  const { data: r, error } = useData<Report>(
    (base ?? "/admin") + "/report?days=" + days,
    15000,
  );
  if (!r) return <p>{error?.message ?? "Loading report…"}</p>;
  return (
    <section className="insight">
      <div className="row between">
        <h3>Operations</h3>
        <select
          style={{ width: "auto" }}
          value={days}
          aria-label="Reporting period"
          onChange={(e) => set(+e.target.value)}
        >
          {[1, 7, 30].map((n) => (
            <option key={n} value={n}>
              {n === 1 ? "Today" : "Last " + n + " days"}
            </option>
          ))}
        </select>
      </div>
      {!base && (
        <>
          <Metrics
            values={{
              "Cash deposits": money(r.cash),
              "Online deposits": money(r.online),
              "Outstanding now": money(r.outstanding),
              "Wallet variance": money(r.variance),
              "Counter handling": seconds(r.handling),
              "Counter wait": seconds(r.wait),
            }}
          />
          <small>
            Variance compares current wallet balances to the full ledger.
            Counter times come from recorded check-ins.
          </small>
          <details>
            <summary>Counter cash checks ({r.counts.length})</summary>
            {r.counts.map((c, i) => (
              <p key={i}>
                {new Date(c.at).toLocaleString("en-IN", {
                  timeZone: "Asia/Kolkata",
                })}{" "}
                · {c.actor} · {money(c.count.counted)} counted ·{" "}
                {money(c.count.expected)} expected · {money(c.count.difference)}{" "}
                difference
              </p>
            ))}
          </details>
        </>
      )}
      {r.data.map((s) => (
        <article key={s.id} className="report">
          <h3>
            {s.name} {s.suspended ? "· Suspended" : ""}
          </h3>
          {s.next && (
            <>
              <small>
                Next slot · {s.next.used} booked + {s.next.reserved} held /{" "}
                {s.next.effective} available capacity · {s.next.carry} late
                points
              </small>
              <progress
                max={s.next.effective || 1}
                value={s.next.used + s.next.reserved}
              />
            </>
          )}
          <Metrics
            values={{
              "Net sales": money(s.net),
              Refunds: money(s.refunded),
              "On time": s.onTime === null ? "—" : s.onTime + "%",
              "Active now": s.active,
              "Pickup wait": seconds(s.meanWait),
              "Peak checked in": s.peak ?? "—",
              "Slot refusals": s.refused,
              "Expired guest holds": s.holds,
            }}
          />
          <p>
            Top items ·{" "}
            {s.top.map(([k, n]) => k + " × " + n).join(", ") || "No orders yet"}
          </p>
          <details>
            <summary>Refund journal ({s.refunds.length})</summary>
            {s.refunds.map((x, i) => (
              <div key={i}>
                {x.token} · {money(x.amount)} · {x.reason} · {x.state}{" "}
                {x.state !== "COMPLETED" && (
                  <Editor
                    button={
                      x.state === "FAILED"
                        ? "Retry refund"
                        : "Simulate failed reversal"
                    }
                    title={x.token + " · " + money(x.amount)}
                    save={async () => {
                      await api("/simulator/refund/" + x.orderId + "/" + x.id, {
                        action: x.state === "FAILED" ? "retry" : "fail",
                      });
                    }}
                  >
                    <p>
                      {x.state === "FAILED"
                        ? "Queue another attempt on the original payment."
                        : "Stop the pending refund to demonstrate recovery."}
                    </p>
                  </Editor>
                )}
              </div>
            ))}
          </details>
          {!base && (
            <div className="tabs">
              <Link className="btn dark compact" to={"/staff/" + s.id}>
                Manage shop
              </Link>
              <Editor
                button={s.suspended ? "Reinstate" : "Suspend"}
                title={s.name}
                save={async (f) => {
                  await api(
                    "/admin/shops/" + s.id,
                    { suspended: !s.suspended, reason: f.get("reason") },
                    "PATCH",
                  );
                }}
              >
                <p>
                  Existing orders remain valid. Reinstated shops stay paused
                  until resumed.
                </p>
                <label>
                  Reason
                  <input name="reason" required />
                </label>
              </Editor>
            </div>
          )}
        </article>
      ))}
      <details>
        <summary>Audit trail · latest 150 actions</summary>
        {r.auditTrail.map((l) => (
          <div key={l._id} className="foodline">
            <b>{l.action}</b> ·{" "}
            {r.data.find((x) => x.id === l.shopId)?.name ?? "Campus"}
            <small>
              {new Date(l.at).toLocaleString()} · {l.actor}
            </small>
          </div>
        ))}
      </details>
    </section>
  );
}
export function Team({ base }: { base: string }) {
  const members = useData<Account[]>(base + "/staff").data;
  return (
    <details>
      <summary>Kitchen team · {members?.length}</summary>
      <Editor
        button="Invite kitchen staff"
        title="Invite a registered user"
        submit="Send invitation"
        save={async (f) => {
          await api(base + "/staff", { email: f.get("email") });
        }}
      >
        <label>
          Campus email
          <input type="email" name="email" required />
        </label>
      </Editor>
      <p>
        Invitations appear in Profile and expire after 48 hours. You can cancel
        them there.
      </p>
      {members?.map((m) => (
        <div key={m._id} className="row between">
          {m.email}
          <Editor
            button="Remove"
            title="Revoke kitchen access?"
            save={async () => {
              await api(base + "/staff/" + m._id, {}, "DELETE");
            }}
          >
            {m.email}
          </Editor>
        </div>
      ))}
    </details>
  );
}
export function Directory() {
  const { user } = useApp();
  const users = useData<Account[]>("/admin/people").data ?? [];
  const campus = useData<{
    name: string;
    dailyLimit: number;
    balanceLimit: number;
  }>("/campus").data;
  const requests = useData<{ _id: string; name: string }[]>(
    "/admin/requests",
    15000,
  ).data;
  return (
    <>
      {requests?.map((r) => (
        <article className="report" key={r._id}>
          <b>{r.name}</b> · {users.find((u) => u._id === r._id)?.email}
          <Editor
            title={"Review " + r.name}
            button="Review application"
            save={async (f) => {
              await api("/admin/requests/" + r._id, { code: f.get("code") });
            }}
          >
            <label>
              Enter an unused uppercase shop code to approve, or type reject
              <input pattern="[A-Z]{2,6}|reject" name="code" required />
            </label>
            <p>
              Approval sends an invitation to the applicant’s profile. The shop
              starts paused after acceptance.
            </p>
          </Editor>
        </article>
      ))}
      {campus && (
        <Editor
          title="Campus settings"
          button="Campus settings"
          save={async (f) => {
            await api(
              "/admin/settings",
              {
                name: f.get("name"),
                balanceLimit: Math.round(Number(f.get("balanceLimit")) * 100),
                dailyLimit: Math.round(Number(f.get("dailyLimit")) * 100),
              },
              "PATCH",
            );
          }}
        >
          <label>
            Campus name
            <input name="name" required defaultValue={campus.name} />
          </label>
          <label>
            Daily deposit limit (₹)
            <input
              type="number"
              name="dailyLimit"
              defaultValue={campus.dailyLimit / 100}
              required
            />
          </label>
          <label>
            Wallet limit (₹)
            <input
              name="balanceLimit"
              type="number"
              required
              defaultValue={campus.balanceLimit / 100}
            />
          </label>
        </Editor>
      )}
      <details>
        <summary>User permissions · {users.length} accounts</summary>
        <p>
          Recipients accept in Profile within 48 hours. Admins must enable MFA.
          Removing a role signs the account out immediately.
        </p>
        {users.map((u) => (
          <div className="row between foodline" key={u._id}>
            <span>
              {u.email}
              {u.registerNo ? " · " + u.registerNo : ""} · {u.role}
            </span>
            {u._id !== user?.id && (
              <Editor
                title={u.email}
                button={
                  u.role === "student" ? "Invite to role" : "Remove campus role"
                }
                submit={
                  u.role === "student" ? "Send invitation" : "Remove access"
                }
                save={async (f) => {
                  await api(
                    "/admin/people/" + u._id,
                    { role: f.get("role") },
                    "PATCH",
                  );
                }}
              >
                <label>
                  Campus role
                  <select name="role">
                    {(u.role === "student"
                      ? ["counter", "admin"]
                      : ["student"]
                    ).map((r) => (
                      <option key={r}>{r}</option>
                    ))}
                  </select>
                </label>
              </Editor>
            )}
          </div>
        ))}
      </details>
    </>
  );
}
export function Dish({ base, m }: { base: string; m?: MenuItem }) {
  return (
    <Editor
      title={m ? "Edit " + m.name : "New menu item"}
      button={m ? "Edit" : "Add dish"}
      save={async (f) => {
        const file = f.get("image") as File;
        let image: string | undefined;
        if (file.size) {
          if (
            !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
            file.size > 90000
          )
            throw Error("Use a PNG, WebP or JPEG under 90 KB.");
          image = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(Error("Unable to read image"));
            reader.readAsDataURL(file);
          });
        }
        const archived = f.has("archive");
        await api(
          base + "/menu" + (m ? "/" + m._id : ""),
          {
            name: f.get("name"),
            category: f.get("category"),
            pricePaise: Math.round(Number(f.get("price")) * 100),
            description: f.get("description"),
            image,
            prepWeight: Number(f.get("weight")),
            archived,
            available: !archived && (m?.archived || m?.available !== false),
          },
          m ? "PATCH" : "POST",
        );
      }}
    >
      <label>
        Name
        <input name="name" defaultValue={m?.name} required />
      </label>
      <label>
        Category
        <input name="category" defaultValue={m?.category} required />
      </label>
      <label>
        Description
        <input
          name="description"
          defaultValue={m?.description}
          maxLength={300}
        />
      </label>
      <label>
        Price (₹)
        <input
          name="price"
          required
          type="number"
          min=".01"
          step=".01"
          defaultValue={m && m.pricePaise / 100}
        />
      </label>
      <label>
        Prep points
        <input
          type="number"
          min={1}
          max={500}
          name="weight"
          required
          defaultValue={m?.prepWeight}
        />
      </label>
      <label>
        Photo · JPEG, PNG, WebP under 90 KB
        <input
          type="file"
          accept="image/jpeg,image/png,image/webp"
          name="image"
        />
      </label>
      {m && (
        <label>
          <input
            type="checkbox"
            name="archive"
            style={{ width: "auto" }}
            defaultChecked={m.archived}
          />{" "}
          Archive this dish
        </label>
      )}
    </Editor>
  );
}
export function EntryCode({ path }: { path: string }) {
  return (
    <details>
      <summary>Visitor QR · open this menu</summary>
      <QRCodeSVG value={location.origin + path} marginSize={4} />
      <small>{location.origin + path}</small>
    </details>
  );
}
