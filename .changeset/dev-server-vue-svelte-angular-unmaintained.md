---
"@langchain/langgraph-api": patch
---

The warning for the deprecated thread stream routes no longer sends `@langchain/vue`, `@langchain/svelte` and `@langchain/angular` 1.x apps to the package's `lts` line (0.4.x). Those packages are no longer maintained, so it moves their apps to `client.runs.stream` from `@langchain/langgraph-sdk` instead: https://docs.langchain.com/oss/javascript/migrate/event-streaming#stream-from-a-deployment
