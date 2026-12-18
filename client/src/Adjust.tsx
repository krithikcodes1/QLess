import { useRef, useState, type ReactNode } from "react";
import type { Order } from "@qless/shared";
import { useAction, useApp, api, cache, money } from "./common";
export function Editor({
  button,
  title,
  children,
  save,
  submit = "Save",
  style = "link",
}: {
  button: string;
  title: string;
  children: ReactNode;
  save: (data: FormData, key: string) => Promise<unknown>;
  submit?: string;
  style?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null),
    key = useRef("");
  const { busy } = useAction(),
    [error, set] = useState(""),
    [pending, setPending] = useState(false);
  return (
    <>
      <button
        className={style}
        onClick={() => {
          set("");
          key.current = crypto.randomUUID();
          ref.current?.showModal();
        }}
      >
        {button}
      </button>
      <dialog
        ref={ref}
        onCancel={(e) => {
          if (pending) e.preventDefault();
        }}
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const form = e.currentTarget;
            if (pending) return;
            setPending(true);
            set("");
            try {
              await save(new FormData(form), key.current);
              ref.current?.close();
              form.reset();
              await cache.invalidateQueries();
            } catch (err) {
              set((err as Error).message);
            } finally {
              setPending(false);
            }
          }}
          onChange={() => (key.current = crypto.randomUUID())}
        >
          <h3>{title}</h3>
          {children}
          {error && (
            <p role="alert" className="warn">
              {error}
            </p>
          )}
          <div className="tabs">
            <button className="btn" disabled={pending || busy}>
              {submit}
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => ref.current?.close()}
            >
              Back
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
export function Adjust({ order: o }: { order: Order }) {
  const path = "/shops/" + o.shopId + "/orders/" + o._id;
  const { message } = useApp();
  return (
    <Editor
      button="Update items or refund"
      title={"Adjust " + o.token}
      submit="Confirm"
      save={async (data, key) => {
        const action = data.get("action"),
          reason = String(data.get("reason")).trim();
        if (action !== "finish" && !reason)
          throw Error("Enter a reason for the refund.");
        if (action === "cancel")
          await api(path, { status: "CANCELLED_BY_STAFF", reason }, "PATCH");
        else
          await api(
            path + "/adjust",
            {
              itemId: data.get("item"),
              quantity: Number(data.get("quantity")),
              action,
              reason: reason || undefined,
            },
            "POST",
            key,
          );
        message(
          action === "finish" ? "Preparation updated" : "Refund recorded",
        );
      }}
    >
      <label>
        Action
        <select name="action">
          {o.status === "PREPARING" && (
            <option value="finish">Mark units prepared</option>
          )}
          <option value="refund">Refund unprepared units</option>
          <option value="cancel">Cancel and refund entire order</option>
        </select>
      </label>
      <label>
        Item
        <select name="item">
          {o.items.map((m) => (
            <option
              key={m.itemId}
              disabled={m.quantity === m.done}
              value={m.itemId}
            >
              {m.name} · {m.quantity - (m.done ?? 0)} left ·{" "}
              {money(m.pricePaise)} each
            </option>
          ))}
        </select>
      </label>
      <label>
        Units
        <input
          type="number"
          name="quantity"
          min="1"
          defaultValue={1}
          required
        />
      </label>
      <small>
        Full cancellation refunds all remaining items regardless of selection.
      </small>
      <label>
        Reason for refund
        <input name="reason" maxLength={200} />
      </label>
    </Editor>
  );
}
export function Close({ base, orders }: { base: string; orders: Order[] }) {
  const { message } = useApp();
  return (
    <Editor
      button="Emergency closure"
      title="Pause and refund this shop?"
      submit="Close shop"
      save={async (data, key) => {
        const r = await api<{ refunded: number }>(
          base + "/close",
          {
            reason: data.get("reason"),
            refundReady: data.get("ready") === "yes",
          },
          "POST",
          key,
        );
        message(r.refunded + " orders refunded");
      }}
    >
      <p>
        Cancel accepted and preparing orders, release guest holds and pause new
        orders until resumed.
      </p>
      <label>
        Ready orders (
        {orders
          .filter((o) => o.status === "READY")
          .map((o) => o.token)
          .join(", ") || "none"}
        )
        <select required name="ready" defaultValue="">
          <option value="">Review pickup availability</option>
          <option value="no">Keep available for collection</option>
          <option value="yes">Cannot hand over · refund all</option>
        </select>
      </label>
      <label>
        Closure reason
        <input name="reason" required maxLength={200} />
      </label>
    </Editor>
  );
}
