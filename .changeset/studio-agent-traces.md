---
"@langchain/langgraph-api": patch
---

A server tracing to an agent (`LANGSMITH_AGENT_ID` / `LANGSMITH_AGENT_ENVIRONMENT`) reports it in `/info` as `langsmith_agent`, and its runs no longer claim the `default` project as their tracing session, so Studio finds their traces
