---
"@langchain/langgraph-sdk": patch
"@langchain/react": patch
---

`seedToolCallsFromMessages` and `reconcileToolCallsFromMessages` now index tool calls by id in a single pass instead of copying the array on each call, and cache parsed `ToolMessage` outputs per message instance. `toolCallsOf` in `@langchain/react` reuses previously parsed `ToolMessage` instances across `values` refreshes when `id`, `status`, and `content` match, avoiding repeated full-history `JSON.parse` and `JSON.stringify` work.
