---
"@langchain/langgraph-sdk": patch
---

Queue a headless tool's resume behind a run still working on the same model response, in `StreamOrchestrator` and the SDK `useStream` hook, instead of interrupting that run with `multitaskStrategy: "interrupt"`. A server tool called in the same response no longer runs twice, and servers that send one interrupt event per tool no longer lose a result when the page sends two resumes. `runsHeadlessTools` and `isLoading` stay true until the queued resume run starts, and a resume dropped or rejected clears both. The SDK `useStream` hook also drops a queued resume if another thread is shown before it starts.
