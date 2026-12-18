export const CHECKPOINT_PREFIX = "checkpoint";
export const CHECKPOINT_WRITE_PREFIX = "checkpoint_write";

// TODO: Consider scoping this shared ZSET by checkpointWritePrefix.
// Savers with the same thread ID can still delete each other's write registry.
export const WRITE_KEYS_ZSET_PREFIX = "write_keys_zset";
