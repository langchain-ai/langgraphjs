---
"@langchain/langgraph": patch
---

A subgraph that doesn't save as it goes (`checkpointer: false`, or `durability: "exit"`) no longer drains. It finishes, and its parent drains at its own boundary, so resuming a drained run never reruns a finished subgraph step.
