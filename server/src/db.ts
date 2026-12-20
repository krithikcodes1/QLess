import mongoose, { mongo } from "mongoose";
import { randomUUID } from "node:crypto";
import type { Shop, MenuItem, Order, BasketLine } from "@qless/shared";
export type Session = mongo.ClientSession;
export type User = {
  _id: string;
  tenantId?: string;
  email: string;
  phone?: string;
  registerNo?: string;
  version?: number;
  passwordHash: string;
  pinHash: string;
  role: "student" | "admin" | "counter" | "superadmin";
  attempts: number;
  lockedUntil: number;
  balance: number;
  qr: string;
  active?: boolean;
  mfaEnabled?: boolean;
  mfaSecret?: string;
  mfaMethod?: "totp";
  mfaLastStep?: number;
  pendingMfa?: { secret: string; expires: number };
};
export type Grant =
  | { role: "admin" | "counter" }
  | { role: "kitchen"; shopId: string; shopName: string }
  | { role: "owner"; draft: Shop; shopName: string };
export type Invitation = {
  _id: string;
  tenantId: string;
  senderId: string;
  recipientId: string;
  recipientEmail: string;
  scope: string;
  expires: Date;
} & Grant;
export type ProviderPaymentState =
  | "created"
  | "pending"
  | "captured"
  | "failed"
  | "cancelled"
  | "refund-pending"
  | "refunded"
  | "disputed";
export type Intent = {
  _id: string;
  tenantId?: string;
  shopId?: string;
  customerId: string;
  amount: number;
  deadline?: number;
  items?: BasketLine[];
  weight?: number;
  expiresAt: number;
  callbackDue?: boolean;
  refunded?: number;
  state: "FAILED" | "PENDING" | "PAID" | "REFUNDED" | "EXPIRED";
  providerState?: ProviderPaymentState;
  provider?: string;
  providerOrderId?: string;
  orderId?: string;
};
export type Tenant = {
  _id: string;
  name: string;
  slug: string;
  status: "active" | "suspended";
  timezone: string;
  allowedDomains: string[];
  walletEnabled: boolean;
  createdAt: number;
};
export type UserSession = {
  _id: string;
  userId: string;
  tenantId: string;
  device: string;
  ip: string;
  createdAt: number;
  lastSeen: number;
  revoked?: boolean;
};
export type PaymentEvent = {
  _id: string;
  eventId: string;
  provider: string;
  intentId: string;
  tenantId: string;
  amount: number;
  state: ProviderPaymentState;
  matched: boolean;
  resolved?: boolean;
  resolutionNote?: string;
  raw?: unknown;
  at: number;
};
export type SupportTicket = {
  _id: string;
  tenantId: string;
  userId: string;
  userEmail?: string; // Legacy tickets only
  orderId?: string;
  token?: string;
  category: "refund" | "order" | "account" | "other";
  subject: string;
  description: string;
  status: "open" | "in_review" | "resolved";
  resolution?: string;
  createdAt: number;
  updatedAt: number;
};
export type DeletionRequest = {
  _id: string;
  tenantId: string;
  userId: string;
  status: "pending" | "reviewing" | "withdrawn" | "closed";
  createdAt: number;
  updatedAt: number;
  outcome?: string;
};
export function db() {
  const c = <T extends mongo.Document>(name: string) =>
    mongoose.connection.db!.collection<T>(name);
  return {
    deployment: c<{ _id: string; environment: string }>("deployment"),
    campus: c<{
      _id: string;
      name: string;
      dailyLimit: number;
      balanceLimit: number;
    }>("campus"),
    invitations: c<Invitation>("invitations"),
    requests: c<{
      tenantId?: string;
      _id: string;
      ownerId: string;
      name: string;
      at: number;
    }>("requests"),
    challenges: c<{
      _id: string;
      sent: number;
      expires: Date;
      hash: string;
      remaining: number;
    }>("challenges"),
    users: c<User>("users"),
    shops: c<Shop>("shops"),
    menu: c<MenuItem>("menu"),
    orders: c<Order>("orders"),
    intents: c<Intent>("intents"),
    ledger: c<{
      _id: string;
      userId: string;
      delta: number;
      handlingMs?: number;
      waitMs?: number;
      ref: string;
      actor: string;
      at: number;
      kind: "cash" | "online" | "purchase" | "refund";
    }>("ledger"),
    receipts: c<{ _id: string; hash: string; result: unknown }>("receipts"),
    counters: c<{ _id: string; seq: number }>("counters"),
    audit: c<{
      _id: string;
      tenantId?: string;
      shopId: string;
      actor: string;
      action: string;
      at: number;
      detail: unknown;
    }>("audit"),
    tenants: c<Tenant>("tenants"),
    sessions: c<UserSession>("sessions"),
    paymentEvents: c<PaymentEvent>("paymentEvents"),
    jobLocks: c<{ _id: string; owner: string; lockedUntil: number }>(
      "jobLocks",
    ),
    deletions: c<DeletionRequest>("deletions"),
    tickets: c<SupportTicket>("tickets"),
  };
}
export async function connect(uri: string, beforeIndexes?: () => Promise<void>) {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  const d = db();
  const hello = await mongoose.connection.db!.admin().command({ hello: 1 });
  if (!hello.setName && hello.msg !== "isdbgrid")
    throw Error("QLess requires a MongoDB replica set");
  await beforeIndexes?.();
  await Promise.all([
    d.invitations.createIndex({ expires: 1 }, { expireAfterSeconds: 0 }),
    d.invitations.createIndex(
      { tenantId: 1, recipientId: 1, scope: 1 },
      { unique: true },
    ),
    d.challenges.createIndex({ expires: 1 }, { expireAfterSeconds: 0 }),
    d.users.createIndex({ email: 1 }, { unique: true }),
    d.users.createIndex({ phone: 1 }, { unique: true, sparse: true }),
    d.users.createIndex({ registerNo: 1 }, { unique: true, sparse: true }),
    d.users.createIndex({ qr: 1 }, { unique: true }),
    d.shops.createIndex({ code: 1 }, { unique: true }),
    d.menu.createIndex({ shopId: 1 }),
    d.orders.createIndex({ shopId: 1, day: 1, token: 1 }, { unique: true }),
    d.orders.createIndex({ shopId: 1, deadline: 1, status: 1 }),
    d.orders.createIndex({ shopId: 1, status: 1, deadline: 1, createdAt: 1 }),
    d.orders.createIndex({ "refunds.state": 1 }, { sparse: true }),
    d.orders.createIndex({ customerId: 1, createdAt: -1 }),
    d.orders.createIndex({ status: 1, expiresAt: 1 }),
    d.ledger.createIndex({ userId: 1, at: -1 }),
    d.intents.createIndex({ shopId: 1, state: 1, expiresAt: 1 }),
    d.audit.createIndex({ shopId: 1, at: -1 }),
    d.receipts.createIndex({ hash: 1 }),
    d.counters.createIndex({ seq: 1 }),
    d.tenants.createIndex({ slug: 1 }, { unique: true }),
    d.sessions.createIndex({ createdAt: 1 }),
    d.users.createIndex({ "pendingMfa.expires": 1 }, { sparse: true }),
    d.deletions.createIndex(
      { tenantId: 1, userId: 1 },
      { unique: true, partialFilterExpression: { status: { $in: ["pending", "reviewing"] } } },
    ),
    d.sessions.createIndex({ userId: 1, revoked: 1 }),
    d.paymentEvents.createIndex({ eventId: 1 }, { unique: true }),
    d.paymentEvents.createIndex({ matched: 1, resolved: 1 }),
    d.tickets.createIndex({ tenantId: 1, userId: 1, createdAt: -1 }),
  ]);
}
export const transaction = <T>(fn: (session: Session) => Promise<T>) =>
  mongoose.connection.transaction(fn, {
    readPreference: "primary",
    writeConcern: { w: "majority" },
  });
export class Problem extends Error {
  constructor(
    public status: number,
    public code: string,
    public details?: unknown,
  ) {
    super(code);
  }
}
export function ensure(
  value: unknown,
  code: string,
  status = 409,
  details?: unknown,
): asserts value {
  if (!value) throw new Problem(status, code, details);
}
// All mutations affecting admission write the same shop document first. MongoDB
// retries conflicting snapshots, including bookings for different deadlines.
export async function lockShop(shopId: string, session: Session) {
  const shop = await db().shops.findOneAndUpdate(
    { _id: shopId },
    { $inc: { revision: 1 } },
    { session, returnDocument: "after" },
  );
  ensure(shop, "SHOP_NOT_FOUND", 404);
  return shop;
}
export async function audit(
  shopId: string,
  actor: string,
  action: string,
  detail: unknown,
  session: Session,
) {
  await db().audit.insertOne(
    { _id: randomUUID(), shopId, actor, action, at: Date.now(), detail },
    { session },
  );
}
