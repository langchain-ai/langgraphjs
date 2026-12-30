---
"@langchain/langgraph-sdk": patch
---

Respect an explicit `streamMode` passed to `submit()` instead of merging auto-tracked modes such as `"values"` from reading `messages` or `toolCalls`.
