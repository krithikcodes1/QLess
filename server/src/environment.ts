import { email } from "@qless/shared";
import { db } from "./db.ts";

export type Environment = "demo" | "development" | "staging" | "live";

export function deployment(env: NodeJS.ProcessEnv) {
  const secure = env.NODE_ENV === "production";
  const environment = env.QLESS_ENV || (secure ? "live" : "development");
  if (
    environment !== "live" &&
    environment !== "staging" &&
    environment !== "demo" &&
    environment !== "development"
  )
    throw Error("Unknown QLESS_ENV");
  const demo = environment === "demo";
  const simulator = demo || env.SIMULATED_GATEWAY === "true";
  if (demo !== (env.DEMO_MODE === "true"))
    throw Error("Set QLESS_ENV=demo and DEMO_MODE=true together");
  if (!demo && env.ALLOW_ROLE_REGISTRATION === "true")
    throw Error("Public role selection is restricted to demo environments");
  if (environment === "development" && secure)
    throw Error("Development cannot run under NODE_ENV=production");
  if (environment === "live" || environment === "staging") {
    if (!secure || simulator)
      throw Error(
        "Live and staging require NODE_ENV=production and disabled simulation",
      );
    if (
      !env.COLLEGE_DOMAIN ||
      !email.safeParse("enrollment@" + env.COLLEGE_DOMAIN).success ||
      /\.(test|invalid|localhost)$/i.test(env.COLLEGE_DOMAIN)
    )
      throw Error("Configure the approved college domain");
  }
  return { environment, secure, demo, simulator } as const;
}

// Claim new databases once. A later change to environment flags cannot reclassify them.
export async function bindDatabase(environment: Environment) {
  const d = db();
  const marker = { _id: "environment" };
  const current = await d.deployment.findOne(marker);
  const seeded = await d.ledger.findOne({
    actor: "simulator",
    ref: "Demo balance",
  });
  if (seeded && environment !== "demo")
    throw Error("Demo data requires a demo database");
  if (current) {
    if (current.environment !== environment)
      throw Error("QLess database environment mismatch");
    return;
  }
  if (!seeded) {
    for (const collection of Object.values(d)) {
      if (collection !== d.deployment && (await collection.findOne({})))
        throw Error(
          "Unmarked database contains data. Review its origin before migration.",
        );
    }
  }
  await d.deployment.updateOne(
    { ...marker, environment },
    { $setOnInsert: { environment } },
    { upsert: true },
  );
}

// Staging is reserved for synthetic accounts on a dedicated test mail domain.
export async function verifyStagingAccounts(domain: string) {
  const suffix = "@" + domain.toLowerCase();
  const users = db().users.find({}, { projection: { email: 1, phone: 1 } });
  for await (const user of users) {
    if (user.phone || !user.email?.toLowerCase().endsWith(suffix))
      throw Error("Staging contains accounts outside its test domain");
  }
}
