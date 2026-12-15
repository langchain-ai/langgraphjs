---
"@langchain/langgraph-sdk": patch
---

`@langchain/vue`, `@langchain/svelte` and `@langchain/angular` are no longer maintained, so the README and the deprecation notes on `HttpAgentServerAdapter`, `StreamController` and the `@langchain/langgraph-sdk/stream` entry no longer send their apps to the `lts` line (0.4.x). They point those apps at `client.runs.stream()` instead: https://docs.langchain.com/oss/javascript/migrate/event-streaming#stream-from-a-deployment
