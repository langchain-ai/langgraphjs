---
"@langchain/langgraph": patch
---

Give conditional edge path functions the same `recursionLimit` in their config as node functions, instead of decrementing it by one.
