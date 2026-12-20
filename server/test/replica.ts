import { MongoMemoryReplSet } from "mongodb-memory-server-core";

// Tests use loopback TCP only. No shared /tmp socket or persistent app data.
export function testReplica(storage?: { dbPath: string; port?: number }) {
  return MongoMemoryReplSet.create({
    instanceOpts: storage ? [storage] : [],
    replSet: { count: 1, ip: "127.0.0.1", args: ["--nounixsocket"] },
  });
}
