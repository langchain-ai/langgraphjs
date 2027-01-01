---
"@langchain/langgraph-checkpoint": patch
---

fix(checkpoint): keep `Date` values in checkpoints

A `Date` in the graph state came back from a checkpoint as an ISO string, so a node that ran after an interrupt or in a later call got a string. `RedisSaver` does not write through this serializer and still returns a string.
