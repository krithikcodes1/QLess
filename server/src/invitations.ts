import { randomUUID } from "node:crypto";
import type { Router } from "express";
import type { Server } from "socket.io";
import { id, z } from "@qless/shared";
import { current, staff, tenantFilter, tenantOf, type Config } from "./auth.ts";
import {
  audit,
  db,
  ensure,
  lockShop,
  transaction,
  type Grant,
  type Invitation,
  type Session,
  type User,
} from "./db.ts";
import { enrolled } from "./mfa.ts";

export function validateRecipient(sender: User, recipient: User | null) {
  ensure(
    recipient &&
      recipient.active !== false &&
      tenantOf(recipient) === tenantOf(sender),
    "USER_NOT_FOUND",
    404,
  );
  ensure(sender._id !== recipient._id, "SELF_EDIT_DISABLED", 403);
  ensure(recipient.role === "student", "STUDENT_ACCOUNT_REQUIRED", 409);
  return recipient;
}

export async function invite(
  sender: User,
  target: User | null,
  grant: Grant,
  session: Session,
) {
  const recipient = validateRecipient(sender, target);
  const tenantId = tenantOf(sender);
  if (grant.role !== "kitchen")
    ensure(sender.role === "admin", "FORBIDDEN", 403);
  const scope =
    grant.role === "kitchen"
      ? grant.shopId
      : grant.role === "owner"
        ? "owner:" + grant.draft.code
        : "campus";
  const key = { tenantId, recipientId: recipient._id, scope };
  const invitation: Invitation = {
    ...key,
    ...grant,
    _id: randomUUID(),
    senderId: sender._id,
    recipientEmail: recipient.email,
    expires: new Date(Date.now() + 48 * 3600000),
  };
  await db().invitations.deleteOne(
    { ...key, expires: { $lte: new Date(Date.now()) } },
    { session },
  );
  ensure(
    !(await db().invitations.findOne(key, { session })),
    "INVITATION_PENDING",
  );
  await db().invitations.insertOne(invitation, { session });
  await audit(
    grant.role === "kitchen" ? grant.shopId : "campus",
    sender._id,
    "INVITED",
    {
      invitationId: invitation._id,
      recipientId: recipient._id,
      role: grant.role,
    },
    session,
  );
  return { invitationId: invitation._id, expires: invitation.expires };
}

export async function revokeAccess(userId: string, session: Session) {
  await db().sessions.updateMany(
    { userId },
    { $set: { revoked: true } },
    { session },
  );
  await db().invitations.deleteMany(
    { $or: [{ recipientId: userId }, { senderId: userId }] },
    { session },
  );
}

export function invitations(api: Router, cfg: Config, io: Server) {
  api.get("/invitations", async (req, res) => {
    const user = await current(req, cfg);
    const items = await db()
      .invitations.find({
        tenantId: tenantOf(user),
        expires: { $gt: new Date(Date.now()) },
        $or: [{ recipientId: user._id }, { senderId: user._id }],
      })
      .toArray();
    res.json(
      items.map((i) => ({
        _id: i._id,
        role: i.role,
        expires: i.expires,
        shopName: "shopName" in i ? i.shopName : undefined,
        outgoing: i.senderId === user._id,
        recipientEmail: i.recipientEmail,
      })),
    );
  });

  api.post("/invitations/:id", async (req, res) => {
    const user = await current(req, cfg);
    const action = z
      .enum(["accept", "decline", "cancel"])
      .parse(req.body.action);
    const invitationId = id.parse(req.params.id);
    const result = await transaction((session) =>
      decideInvitation(user, invitationId, action, session),
    );
    if (action === "accept") {
      io.in("user:" + user._id).disconnectSockets();
      if (result.role === "owner") io.emit("shops:changed");
    }
    res.json(result);
  });
}

export async function decideInvitation(
  user: User,
  invitationId: string,
  action: "accept" | "decline" | "cancel",
  session: Session,
) {
  const tenantId = tenantOf(user);
  const i = await db().invitations.findOneAndDelete(
    {
      _id: invitationId,
      tenantId,
      expires: { $gt: new Date(Date.now()) },
      ...(action === "cancel"
        ? { senderId: user._id }
        : { recipientId: user._id }),
    },
    { session },
  );
  ensure(i, "INVITATION_UNAVAILABLE", 404);
  let signIn = false;
  if (action === "accept") {
    const sender = await db().users.findOne(
      {
        _id: i.senderId,
        active: { $ne: false },
        ...tenantFilter(tenantId),
      },
      { session },
    );
    ensure(sender, "INVITATION_UNAVAILABLE", 404);
    const recipient = validateRecipient(
      sender,
      await db().users.findOne(
        { _id: user._id, email: i.recipientEmail },
        { session },
      ),
    );
    if (i.role === "kitchen") {
      const shop = await lockShop(i.shopId, session);
      staff(shop, sender, true);
      ensure(
        shop.ownerId !== user._id && !shop.kitchen.includes(user._id),
        "ALREADY_STAFF",
      );
      await db().shops.updateOne(
        { _id: shop._id },
        { $addToSet: { kitchen: user._id } },
        { session },
      );
    } else {
      ensure(sender.role === "admin", "INVITATION_UNAVAILABLE", 404);
      if (i.role === "owner") {
        ensure(
          i.draft.ownerId === user._id && i.draft.tenantId === tenantId,
          "FORBIDDEN",
          403,
        );
        await db().shops.insertOne(
          { ...i.draft, learningSince: Date.now() },
          { session },
        );
      } else {
        if (i.role === "admin")
          ensure(enrolled(recipient), "ENABLE_MFA_FIRST", 403);
        await db().users.updateOne(
          { _id: user._id },
          { $set: { role: i.role }, $inc: { version: 1 } },
          { session },
        );
        await revokeAccess(user._id, session);
        signIn = true;
      }
    }
  }
  await audit(
    i.role === "kitchen" ? i.shopId : "campus",
    user._id,
    "INVITATION_" + action.toUpperCase(),
    { invitationId, role: i.role },
    session,
  );
  return { signIn, role: i.role };
}
