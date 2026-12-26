---
"@langchain/langgraph-checkpoint": patch
---

Keep items returned by `InMemoryStore.get()` stable when a later write updates the same key, including reads and writes in a single batch.
