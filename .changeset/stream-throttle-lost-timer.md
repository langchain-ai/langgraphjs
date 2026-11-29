---
"@langchain/langgraph-sdk": patch
---

Live updates no longer stop for good when other code clears one of the SDK's pending timers, for example a `clearTimeout` given a `requestIdleCallback` id, which can match a live timer's id. A stream with `throttle` set (`useStream` in `@langchain/react` always sets it) waited on one timer for every update, so the page showed no live text and each reply appeared only when its run ended. `useMessages`, `useToolCalls` and `useValues` for a subagent or subgraph stopped updating the same way, and streamed tool call args stopped refreshing until the next `values` event. `useStream` in `@langchain/vue`, `@langchain/svelte` and `@langchain/angular` stopped showing streamed messages until the next send, stop or thread switch. A pending timer more than a second overdue now counts as lost, and the next update starts a new one.
