---
"@langchain/langgraph-sdk": patch
---

`client.threads.stream()` now prints a deprecation warning with `console.warn` the first time it is called in a process. The warning says it is removed in the next major, names the replacements (`client.runs.stream()`, `client.runs.joinStream()` and `client.threads.joinStream()`) and links https://docs.langchain.com/oss/javascript/migrate/event-streaming. `StreamController` from `@langchain/langgraph-sdk/stream` calls `client.threads.stream()`, so it prints the warning too. The calls `RemoteGraph` from `@langchain/langgraph` makes for `streamEvents({ version: "v3" })` skip it, since their users never call `client.threads.stream()` themselves.
