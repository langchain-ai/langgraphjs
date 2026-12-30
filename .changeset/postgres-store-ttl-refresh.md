---
"@langchain/langgraph-checkpoint-postgres": patch
---

With `refreshOnRead`, reading an item from `PostgresStore` restarts the TTL the item was stored with. Before, a read replaced it with `defaultTtl`: an item stored for 30 days could expire within the hour, and an item stored without a TTL started to expire. Searches made in graph nodes, vector searches and hybrid searches now restart the TTL too, and the `refreshTtl` option of `PostgresStore.search()` takes effect.
