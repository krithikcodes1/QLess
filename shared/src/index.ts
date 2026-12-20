import { z } from "zod";
export { z };
export const id = z.uuid();
export const email = z.email().toLowerCase();
export const pin = z.string().regex(/^\d{4}$/);
export const registerNo = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9-]{4,24}$/);
export const login = z.strictObject({
  email,
  password: z
    .string()
    .min(8)
    .max(72)
    .refine((p) => new TextEncoder().encode(p).length <= 72),
});
export const register = login.extend({ pin, registerNo });
export const item = z.strictObject({
  description: z.string().trim().max(300).optional(),
  image: z
    .string()
    .max(125000)
    .regex(/^data:image\/(?:jpeg|webp|png);base64,[A-Za-z0-9+/=]+$/)
    .optional(),
  archived: z.boolean().optional(),
  name: z.string().trim().min(1).max(80),
  category: z.string().trim().min(1).max(50),
  pricePaise: z.int().positive().max(1000000),
  prepWeight: z.int().positive().max(500),
  available: z.boolean(),
});
export const shop = z.strictObject({
  name: z.string().trim().min(1).max(80),
  code: z.string().regex(/^[A-Z]{2,6}$/),
  ownerEmail: email,
  openMinute: z.int().min(0).max(1430),
  closeMinute: z.int().min(10).max(1440),
  staffCount: z.int().positive().max(500),
  ordersPerSlot: z.int().positive().max(500),
  averageBasketWeight: z.number().positive().max(500),
  minThroughput: z.int().min(2),
  maxThroughput: z.int().min(2).max(10000),
});
export const line = z.strictObject({
  itemId: id,
  quantity: z.int().positive().max(50),
  pricePaise: item.shape.pricePaise,
});
export const cart = z.strictObject({
  items: z
    .array(line)
    .min(1)
    .max(40)
    .refine((a) => new Set(a.map((i) => i.itemId)).size === a.length),
});
export const booking = cart.extend({ deadline: z.int().positive() });
export const checkout = booking.extend({ pin });
export type MenuItem = z.infer<typeof item> & { _id: string; shopId: string };
export type Shop = Omit<z.infer<typeof shop>, "ownerEmail"> & {
  _id: string;
  tenantId?: string;
  ownerId: string;
  kitchen: string[];
  paused: boolean;
  suspended?: boolean;
  throughput: number;
  revision: number;
  reductions: Record<string, number>;
  boosts: Record<string, number>;
  learningSince: number;
};
export type Status =
  | "ACCEPTED"
  | "PREPARING"
  | "READY"
  | "COLLECTED"
  | "EXPIRED"
  | "CANCELLED_BY_STAFF";
export type BasketLine = z.infer<typeof line> & {
  done?: number;
  name: string;
  prepWeight: number;
};
export type Order = {
  _id: string;
  shopId: string;
  customerId: string;
  deadline: number;
  createdAt: number;
  token: string;
  day: string;
  items: BasketLine[];
  totalPaise: number;
  weight: number;
  status: Status;
  readyAt?: number;
  arrivedAt?: number;
  pickupVersion?: number;
  refunds?: {
    id: string;
    at: number;
    amount: number;
    item: string;
    quantity: number;
    reason: string;
    state: "PENDING" | "COMPLETED" | "FAILED";
  }[];
  spent?: number;
  expiresAt?: number;
  history: { at: number; status: Status; actor: string; reason?: string }[];
};
export { dishes, outlets } from "./catalog.ts";
export * from "./engine.ts";
export * from "./rush.ts";
