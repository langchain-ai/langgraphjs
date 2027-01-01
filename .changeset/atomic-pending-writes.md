---
"@langchain/langgraph-checkpoint": patch
---

Prevent `MemorySaver.putWrites()` from leaving partial pending writes when serialization fails.
