---
"@langchain/langgraph-checkpoint": patch
---

Fix `MemorySaver.list()` skipping checkpoints when paginating across threads or namespaces with `before` and `limit`.
