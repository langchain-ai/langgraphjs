---
"@langchain/langgraph-sdk": patch
---

A run whose `onError` or `onFinish` throws no longer fails every run submitted after it without starting them. The throw still rejects that run's own `submit`.
