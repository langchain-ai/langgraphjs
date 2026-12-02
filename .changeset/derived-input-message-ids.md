---
"@langchain/langgraph": patch
---

A root graph's input messages without an id, or with an empty one, get an id derived from the run id, `uuid5("input:{key}:{index}", runId)`, when the run has one (`configurable.run_id`, else `runId`). The id matches Python's, and a server can find a run's input messages from the run alone. `inputMessageId(runId, key, index)` is exported. Graphs a node invokes and runs without a run id keep random ids.
