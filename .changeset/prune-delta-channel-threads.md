---
"@langchain/langgraph-checkpoint-postgres": minor
---

`PostgresSaver.prune` with `"keep_latest"` now prunes threads that use a `DeltaChannel`, where it threw a `DeltaChannelPruneError` before. The latest checkpoint rebuilds such a channel from older ones, so `prune` also keeps the ones holding the channel's writes, back to its last snapshot, and makes the parent of each kept checkpoint the next one kept. After `updateState`, it can keep more than it needs until the next run. Only the latest checkpoint is promised to read right: with several `DeltaChannel`s, an older one can miss part of a value.

To prune such a thread while it runs, the process that runs it needs `@langchain/langgraph` 1.5.0 or later, as earlier versions could save a checkpoint before the writes it is rebuilt from, and version 1.1.3 or later of this package, as earlier ones could read a history that a prune was cutting.

`DeltaChannelPruneError` is deprecated and will be removed in the next major version. Nothing throws it anymore, so a job that catches it to skip those threads no longer needs to.
