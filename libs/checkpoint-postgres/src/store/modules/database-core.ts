import pg from "pg";
import type { Item } from "@langchain/langgraph-checkpoint";
import { TTLConfig, IndexConfig } from "./types.js";

/**
 * Core database operations and connection management.
 * Shared by all modules to avoid duplication.
 */
export class DatabaseCore {
  public readonly pool: pg.Pool;

  public readonly schema: string;

  public readonly ttlConfig?: TTLConfig;

  public readonly indexConfig?: IndexConfig;

  public readonly textSearchLanguage: string;

  constructor(
    pool: pg.Pool,
    schema: string,
    ttlConfig?: TTLConfig,
    indexConfig?: IndexConfig,
    textSearchLanguage?: string
  ) {
    this.pool = pool;
    this.schema = schema;
    this.ttlConfig = ttlConfig;
    this.indexConfig = indexConfig;
    this.textSearchLanguage = textSearchLanguage || "english";
  }

  async withClient<T>(
    operation: (client: pg.PoolClient) => Promise<T>
  ): Promise<T> {
    const client = await this.pool.connect();
    try {
      return await operation(client);
    } finally {
      client.release();
    }
  }

  calculateExpiresAt(ttl?: number): Date | null {
    const effectiveTtl = ttl ?? this.ttlConfig?.defaultTtl;
    if (!effectiveTtl) return null;
    return new Date(Date.now() + effectiveTtl * 60 * 1000);
  }

  /**
   * Restart the TTL of items that were just read. Items without a TTL keep none.
   *
   * An item's TTL is not stored, but every write and refresh sets `updated_at`, so
   * `expires_at - updated_at` is the TTL the item was given.
   */
  async refreshTtl(
    client: pg.PoolClient,
    items: Pick<Item, "namespace" | "key">[],
    refresh = this.ttlConfig?.refreshOnRead
  ): Promise<void> {
    if (!refresh || items.length === 0) return;

    // Skip a row that another query has locked: that query sets the TTL itself, and
    // concurrent reads of the same items cannot deadlock.
    // The TTL is added in seconds: if it were added in days, each read would move it by
    // an hour when the clocks change before it ends, in the time zone of the session.
    await client.query(
      `
      UPDATE "${this.schema}".store
      SET expires_at = CURRENT_TIMESTAMP
            + EXTRACT(EPOCH FROM expires_at - updated_at) * INTERVAL '1 second',
          updated_at = CURRENT_TIMESTAMP
      WHERE (namespace_path, key) IN (
        SELECT s.namespace_path, s.key
        FROM "${this.schema}".store s
        JOIN unnest($1::text[], $2::text[]) AS r(namespace_path, key)
          USING (namespace_path, key)
        WHERE s.expires_at IS NOT NULL
        FOR UPDATE OF s SKIP LOCKED
      )
    `,
      [
        items.map((item) => item.namespace.join(":")),
        items.map((item) => item.key),
      ]
    );
  }
}
