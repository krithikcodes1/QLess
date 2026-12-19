import { Server } from "socket.io";
import type { Server as HttpServer } from "node:http";
import type { Order } from "@qless/shared";
import { db } from "./db.ts";
import { authenticate, isAllowedOrigin, tenantFilter, tenantOf, type Config } from "./auth.ts";
import { estimates } from "./scheduling.ts";

export async function queueTimes(shopId: string) {
  const shop = await db().shops.findOne({ _id: shopId });
  if (!shop) return new Map<string, number>();
  const orders = await db()
    .orders.find({ shopId, status: { $in: ["ACCEPTED", "PREPARING"] } })
    .toArray();
  return estimates(shop, orders, Date.now());
}
export function realtime(server: HttpServer, cfg: Config) {
  const io = new Server(server, {
    cors: {
      origin: (origin, cb) => cb(null, isAllowedOrigin(origin, cfg)),
      credentials: true,
    },
    allowRequest: (req, done) =>
      done(null, isAllowedOrigin(req.headers.origin, cfg)),
  });
  io.on("connection", async (socket) => {
    try {
      const u = await authenticate(socket.request.headers.cookie, cfg);
      if (u) {
        const tId = tenantOf(u);
        socket.join("user:" + u._id);
        socket.join("tenant:" + tId);
        if (u.role !== "superadmin") {
          const shops = await db()
            .shops.find({
              $and: [
                tenantFilter(tId),
                u.role === "admin"
                  ? {}
                  : { $or: [{ ownerId: u._id }, { kitchen: u._id }] },
              ],
            })
            .toArray();
          for (const s of shops) socket.join("staff:" + s._id);
        }
      }
      socket.on("tenant:join", (requestedTenantId: string, ack?: (res: { ok: boolean }) => void) => {
        if (!u || tenantOf(u) !== requestedTenantId) {
          ack?.({ ok: false });
          return;
        }
        socket.join("tenant:" + requestedTenantId);
        ack?.({ ok: true });
      });
      socket.emit("subscribed");
    } catch {
      socket.disconnect();
    }
  });
  // Coalesce read invalidations during bursts. Private order events stay immediate.
  const dirty = new Set<string>();
  function changed(shopId: string) {
    if (dirty.has(shopId)) return;
    dirty.add(shopId);
    setTimeout(() => {
      dirty.delete(shopId);
      io.emit("slot:update", { shopId });
      io.to("staff:" + shopId).emit("queue:update", { shopId });
    }, 200).unref();
  }
  function notify(o: Order) {
    changed(o.shopId);
    if (o.status === "ACCEPTED")
      io.to("staff:" + o.shopId).emit("order:arrived", {
        orderId: o._id,
        createdAt: o.createdAt,
      });
    io.to("user:" + o.customerId).emit("order:status", {
      orderId: o._id,
      status: o.status,
    });
    if (["READY", "COLLECTED", "EXPIRED"].includes(o.status))
      io.emit("board:ready", { shopId: o.shopId });
  }
  const late = new Map<string, number>();
  async function delays() {
    const orders = await db()
      .orders.find({ status: { $in: ["ACCEPTED", "PREPARING"] } })
      .toArray();
    const active = new Set<string>();
    for (const [shopId, queue] of Map.groupBy(orders, (o) => o.shopId)) {
      const shop = await db().shops.findOne({ _id: shopId });
      if (!shop) continue;
      const times = estimates(shop, queue, Date.now());
      for (const o of queue) {
        const eta = times.get(o._id)!;
        if (eta <= o.deadline) continue;
        active.add(o._id);
        if (Math.abs(eta - (late.get(o._id) ?? 0)) >= 60000) {
          io.to("user:" + o.customerId).emit("delay:notice", {
            orderId: o._id,
            estimatedReadyAt: eta,
          });
          late.set(o._id, eta);
        }
      }
    }
    for (const id of late.keys()) if (!active.has(id)) late.delete(id);
  }
  return { io, notify, changed, delays };
}
