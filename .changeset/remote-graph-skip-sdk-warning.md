---
"@langchain/langgraph": patch
---

`RemoteGraph.streamEvents({ version: "v3" })` marks its `client.threads.stream()` calls, so the SDK's deprecation warning for that method, which would send its users to a call they never made, doesn't fire for them.
