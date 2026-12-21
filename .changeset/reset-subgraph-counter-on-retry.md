---
"@langchain/langgraph": patch
---

Reset `subgraphCounter` when retrying a task so retried subgraphs resume their own checkpoint namespace instead of starting under a new `|n` suffix.
