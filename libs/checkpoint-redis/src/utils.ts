/**
 * Escape special characters in a string for use in RediSearch TAG field queries.
 *
 * RediSearch TAG fields have special characters that need escaping when used
 * within curly braces: , . < > { } [ ] " ' : ; ! @ # $ % ^ & * ( ) - + = ~ | \ ? /
 *
 * This function is used to prevent RediSearch query injection attacks when
 * building queries with user-provided filter values.
 *
 * @param value - The string value to escape
 * @returns The escaped string safe for use in RediSearch TAG queries
 */
export function escapeRediSearchTagValue(value: string): string {
  // Handle empty string as a special case - use a placeholder
  if (value === "") {
    return "__EMPTY_STRING__";
  }
  // Escape backslashes first, then all other special characters
  return value
    .replace(/\\/g, "\\\\")
    .replace(/[-\s,.:<>{}[\]"';!@#$%^&*()+=~|?/]/g, "\\$&");
}

/**
 * Characters that are interpreted as wildcards or escapes by Redis pattern
 * commands (KEYS, SCAN MATCH, PSUBSCRIBE, etc.). Embedding any of these in a
 * caller-controlled key component allows pattern injection: a `thread_id` of
 * `"*"` causes `KEYS "checkpoint:*:..."` to enumerate every tenant, and
 * inside `deleteThread` deletes them.
 *
 * The `:` delimiter is intentionally NOT rejected. LangGraph emits it as a
 * legitimate part of `checkpoint_ns` for subgraphs / nested graphs, where the
 * namespace is built as `${name}${CHECKPOINT_NAMESPACE_END}${taskId}` with
 * `CHECKPOINT_NAMESPACE_END === ":"` (joined by `|`). Rejecting `:` would
 * throw on every subgraph checkpoint. The colon is only ever a literal in the
 * key, so it does not enable glob/pattern injection.
 */
const REDIS_KEY_FORBIDDEN = /[*?[\]\\]/;

/**
 * Asserts that a value sourced from {@link RunnableConfig.configurable} (or
 * any other caller-influenced position) is safe to embed directly into a
 * Redis key or KEYS / SCAN MATCH pattern.
 *
 * Without this guard a caller that can shape `thread_id`, `checkpoint_ns`,
 * `checkpoint_id`, or `task_id` (multi-tenant SDK deployments where the
 * config originates from request input, webhook bodies that flow into a
 * persisted thread, etc.) can promote a string field into a glob pattern
 * (`*`, `?`, `[...]`) or escape character (`\\`), causing the saver to
 * read, overwrite, or delete checkpoints belonging to other tenants. The
 * `deleteThread` path is the most severe: a `threadId` of `"*"` issues
 * `client.keys("checkpoint:*:*")` followed by `client.del(...)`, wiping the
 * entire database. CWE-943 (Improper Neutralization of Special Elements in
 * Data Query Logic) and CWE-77 (Improper Neutralization of Special Elements
 * in a Command).
 *
 * @param field Name of the configurable field, used in the error message.
 * @param value Value to validate.
 * @param options.allowEmpty When true the empty string is accepted (used for
 *                            the documented empty `checkpoint_ns` default);
 *                            otherwise an empty string is rejected the same
 *                            way as undefined / null.
 */
export function assertSafeKeyComponent(
  field: string,
  value: unknown,
  options: { allowEmpty?: boolean } = {}
): asserts value is string {
  const { allowEmpty = false } = options;
  if (typeof value !== "string") {
    const observed =
      value === null
        ? "null"
        : value === undefined
          ? "undefined"
          : Array.isArray(value)
            ? "array"
            : typeof value;
    throw new Error(
      `Invalid configurable value for key "${field}": expected a string identifier (got ${observed}). This guard protects Redis keys and KEYS/SCAN patterns from glob and command injection.`
    );
  }
  if (!allowEmpty && value === "") {
    throw new Error(
      `Invalid configurable value for key "${field}": empty string is not permitted as a Redis key component.`
    );
  }
  if (REDIS_KEY_FORBIDDEN.test(value)) {
    throw new Error(
      `Invalid configurable value for key "${field}": value contains a Redis pattern meta-character (one of * ? [ ] \\). This guard protects Redis keys and KEYS/SCAN patterns from glob and command injection.`
    );
  }
}

/** RedisSaver stores an empty `checkpoint_ns` as this placeholder. */
const EMPTY_NS = "__empty__";

/**
 * Of the keys a `<prefix>:<threadId>:*` KEYS pattern returned, keep the ones
 * that belong to `threadId`.
 *
 * In a Redis pattern `*` also matches `:`, and `:` is allowed in a thread id,
 * so `checkpoint:a:*` also returns the keys of thread `a:b`. The key alone
 * cannot tell where the thread id ends (`checkpoint_ns` may contain `:` too),
 * but every checkpoint, write and blob document stores its own `thread_id`,
 * `checkpoint_ns` and `checkpoint_id`.
 *
 * `docKeys` are JSON document keys; a key whose document has a different
 * `thread_id` is left out. `zsetKeys` are write-key sorted sets, which hold no
 * document: one is kept unless it is the sorted set of a document of another
 * thread found here (`write_keys_zset:<thread>:<ns>:<checkpoint_id>`), so
 * stray sorted sets of `threadId` are still deleted.
 */
export async function keysOwnedByThread(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: any,
  threadId: string,
  docKeys: string[],
  zsetKeys: string[],
  zsetPrefix: string
): Promise<string[]> {
  const owned: string[] = [];
  const foreignZsets = new Set<string>();
  const fields = await Promise.all(
    docKeys.map((key) =>
      client.json.get(key, {
        path: "$['thread_id','checkpoint_ns','checkpoint_id']",
      })
    )
  );
  docKeys.forEach((key, i) => {
    const values = fields[i];
    // Gone since KEYS ran (TTL or a concurrent delete): nothing to delete.
    if (!Array.isArray(values) || values.length === 0) return;
    const [docThreadId, ns, checkpointId] = values;
    if (docThreadId === threadId) {
      owned.push(key);
    } else if (typeof docThreadId === "string") {
      const checkpointNs = ns === EMPTY_NS ? "" : ns;
      foreignZsets.add(
        `${zsetPrefix}:${docThreadId}:${checkpointNs}:${checkpointId}`
      );
    }
  });
  for (const key of zsetKeys) {
    if (!foreignZsets.has(key)) owned.push(key);
  }
  return owned;
}
