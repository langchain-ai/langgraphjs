---
"@langchain/langgraph-sdk": patch
---

`useStream` from `@langchain/langgraph-sdk/react` no longer compares every message with every other message on each render when building history metadata, so rerendering a long thread stays linear in the number of messages.
