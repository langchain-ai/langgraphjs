---
"@langchain/langgraph-checkpoint-postgres": patch
---

`PostgresStore.search` no longer ignores a `$in` filter whose list is empty or isn't an array. It now returns no items, like `InMemoryStore` and `RedisStore`.
