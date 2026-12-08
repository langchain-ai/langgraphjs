---
"@langchain/langgraph-sdk": patch
---

A `StreamOrchestrator` no longer runs a thread's pending headless tools after `dispose()`. A thread load or a run's last read that lands after it no longer runs the tools it finds, a tool scheduled just before it no longer starts, and a tool that answers after it no longer submits its resume.
