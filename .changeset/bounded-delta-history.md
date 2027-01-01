---
"@langchain/langgraph-checkpoint": patch
---

Stop `MemorySaver.getDeltaChannelHistory()` from traversing older checkpoints once it finds the seeds for all requested channels.
