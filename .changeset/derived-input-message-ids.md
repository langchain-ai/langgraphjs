---
"@langchain/langgraph": patch
---

A root graph's input messages without an id, or with an empty one, get an id derived from the run's `configurable.run_id`, `uuid5("input:{key}:{index}", runId)`, when it is a UUID. The id matches Python's, and a server can find a run's input messages from the run alone. `inputMessageId(runId, key, index)` is exported. Graphs a node invokes, `Command` input, and runs without a `configurable.run_id` keep random ids; the trace `runId` is not used. A derived id already on the thread (a reused run id) logs a warning and gets a random id.
