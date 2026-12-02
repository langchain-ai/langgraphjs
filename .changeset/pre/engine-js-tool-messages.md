---
"@langchain/langgraph-sdk": patch
---

A `ToolMessage` from a JS graph's tools node now shows in the main conversation while the run streams. JS graphs on older `@langchain/langgraph` name a node's messages with the node's own task (`messages|tools:<task id>`), so the engine took the tools node's results for a subagent's and dropped them, and every tool call showed as running until the thread was read again. It now goes by the message's `langgraph_checkpoint_ns`, and so does the namespace filter on run streams and subagent panels.
