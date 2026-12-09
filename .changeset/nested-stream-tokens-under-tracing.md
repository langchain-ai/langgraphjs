---
"@langchain/langgraph": patch
---

With LangSmith tracing on, a graph streamed with `streamMode: "messages"` from inside another graph's node streams its models' tokens again, each once, instead of only each node's returned message.
