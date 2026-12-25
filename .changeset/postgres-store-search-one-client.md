---
"@langchain/langgraph-checkpoint-postgres": patch
---

fix(langgraph-checkpoint-postgres): stop concurrent `PostgresStore` text searches in graphs from deadlocking the connection pool
