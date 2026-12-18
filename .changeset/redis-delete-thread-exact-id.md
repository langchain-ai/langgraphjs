---
"@langchain/langgraph-checkpoint-redis": patch
---

`RedisSaver.deleteThread` and `ShallowRedisSaver.deleteThread` now delete only the given thread's keys. The `KEYS` patterns they use end in `*`, which also matches `:`, so deleting thread `slack:C123` also deleted every thread whose id starts with `slack:C123:` (for example `slack:C123:T456`). Each matched key is now kept only when its stored `thread_id` is exactly the given id.
