---
"@langchain/langgraph-sdk": patch
---

fix(sdk): keep reconnecting a run stream when the reconnect fetch fails with "Failed to fetch" or "NetworkError", instead of giving up after one attempt in Chrome and Firefox
