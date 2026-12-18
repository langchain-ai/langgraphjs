---
"@langchain/langgraph-checkpoint": patch
---

`MemorySaver.putWrites` treats a missing `checkpoint_ns` as `""`, like `put` does, so `updateState` with only `thread_id` and `checkpoint_id` no longer throws.
