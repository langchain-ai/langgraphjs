---
"@langchain/langgraph-sdk": patch
---

`client.threads.stream()` now prints a deprecation warning with `console.warn` the first time it is called in a process. The warning says it is removed in the next major, names the replacements (`client.runs.stream()`, `client.runs.joinStream()` and `client.threads.joinStream()`) and links https://docs.langchain.com/oss/javascript/migrate/event-streaming. `StreamController` from `@langchain/langgraph-sdk/stream` calls `client.threads.stream()`, so it prints the warning too.
