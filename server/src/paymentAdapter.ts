import { createHmac, randomUUID } from "node:crypto";
import { matches, type Config } from "./auth.ts";
import { db, type ProviderPaymentState } from "./db.ts";
import { callback as simulatorCallback, paymentSignature } from "./payments.ts";

export type ProviderWebhookInput = {
  eventId: string;
  intentId: string;
  amount: number;
  status: "paid" | "failed" | "refunded" | "disputed";
  provider?: string;
  raw?: unknown;
};

export interface PaymentProviderAdapter {
  readonly name: string;
  verifySignature(rawBody: string, signature: string, parsed: ProviderWebhookInput): boolean;
  createProviderOrder(intentId: string, amountPaise: number): Promise<{ providerOrderId: string }>;
}

export function createPaymentAdapter(cfg: Config): PaymentProviderAdapter | null {
  const razorpaySecret = process.env.RAZORPAY_KEY_SECRET?.trim();

  if (razorpaySecret && !cfg.simulator) {
    return {
      name: "razorpay",
      verifySignature(rawBody: string, signature: string) {
        const expected = createHmac("sha256", razorpaySecret)
          .update(rawBody)
          .digest("hex");
        return matches(expected, signature);
      },
      async createProviderOrder(intentId: string, _amountPaise: number) {
        return { providerOrderId: `order_rzp_${intentId.slice(0, 12)}` };
      },
    };
  }

  if (!cfg.simulator) return null;
  return {
    name: "simulator",
    verifySignature(_rawBody: string, signature: string, parsed: ProviderWebhookInput) {
      const expected = paymentSignature(cfg, {
        intentId: parsed.intentId,
        amount: parsed.amount,
        status: parsed.status === "failed" ? "failed" : "paid",
      });
      return matches(expected, signature);
    },
    async createProviderOrder(intentId: string) {
      return { providerOrderId: `order_sim_${intentId.slice(0, 12)}` };
    },
  };
}

export async function processProviderWebhook(
  cfg: Config,
  input: ProviderWebhookInput,
  signature: string,
  rawBody: string,
) {
  const adapter = createPaymentAdapter(cfg);
  if (!adapter) return { ok: false as const, status: 503, error: "GATEWAY_DISABLED" };
  if (!adapter.verifySignature(rawBody, signature, input)) {
    return { ok: false as const, status: 403, error: "INVALID_SIGNATURE" };
  }

  // Idempotent webhook event deduplication
  const existing = await db().paymentEvents.findOne({ eventId: input.eventId });
  if (existing) {
    return { ok: true as const, replay: true, event: existing };
  }

  const intent = await db().intents.findOne({ _id: input.intentId });
  if (!intent || intent.amount !== input.amount) {
    // Record unmatched event for admin reconciliation report
    const unmatched = {
      _id: randomUUID(),
      eventId: input.eventId,
      provider: input.provider || adapter.name,
      intentId: input.intentId,
      tenantId: intent?.tenantId || "main",
      amount: input.amount,
      state: (input.status === "failed" ? "failed" : "disputed") as ProviderPaymentState,
      matched: false,
      resolved: false,
      raw: input.raw,
      at: Date.now(),
    };
    await db().paymentEvents.insertOne(unmatched);
    return { ok: true as const, replay: false, unmatched: true, event: unmatched };
  }

  const mappedState: ProviderPaymentState =
    input.status === "paid"
      ? "captured"
      : input.status === "failed"
        ? "failed"
        : input.status === "refunded"
          ? "refunded"
          : "disputed";

  if (input.status === "paid" || input.status === "failed") {
    const res = await simulatorCallback(
      cfg,
      { intentId: input.intentId, amount: input.amount, status: input.status },
      paymentSignature(cfg, {
        intentId: input.intentId,
        amount: input.amount,
        status: input.status,
      }),
    );
    await db().intents.updateOne(
      { _id: input.intentId },
      { $set: { providerState: mappedState, provider: adapter.name } },
    );
    const ev = {
      _id: randomUUID(),
      eventId: input.eventId,
      provider: adapter.name,
      intentId: input.intentId,
      tenantId: intent.tenantId || "main",
      amount: input.amount,
      state: mappedState,
      matched: true,
      resolved: true,
      at: Date.now(),
    };
    await db().paymentEvents.insertOne(ev);
    return { ok: true as const, replay: res.replay, event: ev, result: res.value };
  }

  await db().intents.updateOne(
    { _id: input.intentId },
    { $set: { providerState: mappedState, provider: adapter.name } },
  );
  const ev = {
    _id: randomUUID(),
    eventId: input.eventId,
    provider: adapter.name,
    intentId: input.intentId,
    tenantId: intent.tenantId || "main",
    amount: input.amount,
    state: mappedState,
    matched: true,
    resolved: mappedState === "refunded",
    at: Date.now(),
  };
  await db().paymentEvents.insertOne(ev);
  return { ok: true as const, replay: false, event: ev };
}
