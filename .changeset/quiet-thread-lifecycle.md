---
"@langchain/langgraph-sdk": patch
---

Ignore deferred lifecycle completion callbacks after rebinding to a new thread, so an old run cannot clear the new thread's loading state or trigger queue draining.
