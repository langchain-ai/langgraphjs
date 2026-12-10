---
"@langchain/langgraph": patch
---

When one task in a step stops at an interrupt and another drains, the step now ends as the interrupt, whichever finishes first. Before, it could end as drained, and resuming it would skip an `interruptBefore` / `interruptAfter`. A real error in the same step still wins over both, and a drain no longer cancels the step's other tasks.
