---
"@langchain/langgraph": minor
---

Deprecate event streaming: `streamEvents({ version: "v3" })` and the run object it returns, `RemoteGraph.streamEvents({ version: "v3" })`, stream transformers (`compile({ transformers })` and `withConfig({ streamTransformers })`), the `@langchain/langgraph/stream` entrypoint and the v3 streaming exports. Everything keeps working and carries `@deprecated` JSDoc. The first `streamEvents({ version: "v3" })` call in a process logs a warning, and so does the first `RemoteGraph` v3 call. Passing transformers to `compile()` or `withConfig()` logs nothing. Use `graph.stream()` with `streamMode` instead, and write custom data with `config.writer`. `RemoteGraph` event streaming will be removed in 1.9.0 and in-process event streaming in 2.0. See https://docs.langchain.com/oss/javascript/migrate/event-streaming
