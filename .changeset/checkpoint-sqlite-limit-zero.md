---
"@langchain/langgraph-checkpoint-sqlite": patch
---

`SqliteSaver.list()` now honors `limit: 0` by adding `LIMIT 0`, returning an empty page instead of every checkpoint.
