import { createClient, createCluster } from "redis";

/**
 * Listens to the `error` events of a client that only this package can reach.
 * Without a listener, a lost connection (Redis restart, network failure) ends
 * the process, although the client reconnects by itself.
 */
function onError(error: NodeJS.ErrnoException) {
  // The message is empty if the host has several addresses and none answers.
  console.warn("Redis connection error:", error.message || error.code);
}

/** Connects to a server, or rejects if it can't be reached. */
export async function connectClient(url: string) {
  const client: ReturnType<typeof createClient> = createClient({ url });
  await client.connect();
  // Not earlier: with a listener, `connect()` tries forever instead of rejecting.
  client.on("error", onError);
  return client;
}

/** Connects to a cluster, or rejects if no root node can be reached. */
export async function connectCluster(rootNodes: Array<{ url: string }>) {
  const cluster: ReturnType<typeof createCluster> = createCluster({
    rootNodes,
  });
  // Not later: without a listener, `connect()` rejects at the first root node
  // that is down instead of trying the others.
  cluster.on("error", onError);
  await cluster.connect();
  return cluster;
}
