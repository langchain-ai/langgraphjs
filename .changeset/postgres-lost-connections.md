---
"@langchain/langgraph-checkpoint-postgres": patch
---

A Postgres connection lost to a server restart, a failover or a network failure no longer ends the process when `PostgresSaver.fromConnString` or `PostgresStore` created the pool: nothing listened to the `error` events of these pools. An idle connection is replaced, with a warning on the console, and an operation that was using the connection rejects. A pool given to `new PostgresSaver(pool)` is left as it is; the README shows the listeners it needs.
