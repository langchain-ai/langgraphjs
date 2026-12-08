---
"@langchain/langgraph-sdk": patch
---

The `mutate` function on a stream's thread history now re-fetches the history when called on its own, as in `const { mutate } = history; await mutate()`. It was an unbound method that read the thread id from `this`, so any call that was not on the orchestrator itself threw a `TypeError`.
