---
"@langchain/langgraph-checkpoint-postgres": minor
---

`PostgresSaver.prune` with `"keep_latest"` now prunes threads that use a `DeltaChannel`, where it threw a `DeltaChannelPruneError` before. The latest checkpoint rebuilds such a channel from older ones, so `prune` also keeps the ones holding the channel's writes, back to its last snapshot, and makes the parent of each kept checkpoint the next one kept. After `updateState`, it can keep more than it needs until the next run. Only the latest checkpoint is promised to read right: with several `DeltaChannel`s, an older one can miss part of a value.

To prune such a thread while it runs, the process that runs it needs `@langchain/langgraph` 1.5.0 or later, as earlier versions could save a checkpoint before the writes it is rebuilt from, and this version of this package or later, as earlier ones could read a history that a prune was cutting. Don't prune a thread while two runs overlap on it, as the other run can lose earlier values without an error.

`PostgresSaver.getDeltaChannelHistory` no longer returns a cut history without an error when a prune commits while it reads a thread with a missing parent checkpoint. It read such a thread one checkpoint at a time, and now reads all of its checkpoints in one query, which is also much faster on a long thread.

`DeltaChannelPruneError` is deprecated and will be removed in the next major version. Nothing throws it anymore, so a job that catches it to skip those threads no longer needs to.
