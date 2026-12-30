import pg from "pg";

/**
 * Creates a pool that only this package can reach, so nobody else can listen to
 * its `error` events. Without a listener, a lost connection (server restart,
 * failover, network failure) ends the process.
 */
export function createPool(config: pg.PoolConfig): pg.Pool {
  const pool = new pg.Pool(config);
  // The pool has already dropped the idle connection, and opens another when it
  // needs to. The error holds the whole client, so log only its message.
  pool.on("error", (error) => {
    console.warn("Lost an idle Postgres connection:", error.message);
  });
  // A connection in use emits on its client. The query that is running, or else
  // the next one, rejects, so the caller knows already. Listen from the start:
  // when `pool.connect()` resolves, the pool has already stopped listening.
  pool.on("connect", (client) => {
    client.on("error", () => {});
  });
  return pool;
}
