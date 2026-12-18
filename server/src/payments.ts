import { sign, matches, type Config } from "./auth.ts";
import { db, ensure, transaction, Problem } from "./db.ts";
import { settle } from "./commerce.ts";
import { z, id } from "@qless/shared";

const event = z.strictObject({
  intentId: id,
  amount: z.int().positive(),
  status: z.enum(["paid", "failed"]),
});
export function paymentSignature(cfg: Config, body: unknown) {
  return sign(cfg, "gateway:" + JSON.stringify(event.parse(body)));
}
export async function callback(cfg: Config, body: unknown, signature: string) {
  const e = event.parse(body);
  ensure(
    matches(paymentSignature(cfg, e), signature),
    "INVALID_SIGNATURE",
    403,
  );
  return transaction(async (session) => {
    const i = await db().intents.findOne({ _id: e.intentId }, { session });
    ensure(i && i.amount === e.amount, "PAYMENT_MISMATCH");
    if (e.status === "failed") {
      if (i.state !== "PENDING") return { value: i, replay: true };
      i.state = "FAILED";
      await db().intents.replaceOne({ _id: i._id }, i, { session });
      return { value: i, replay: false };
    }
    try {
      return await settle(i._id, session);
    } catch (error) {
      if (
        !(error instanceof Problem) ||
        !["BALANCE_LIMIT", "DAILY_LIMIT"].includes(error.code)
      )
        throw error;
      i.state = "REFUNDED";
      i.refunded = i.amount;
      await db().intents.replaceOne({ _id: i._id }, i, { session });
      return { value: i, replay: false };
    }
  });
}
