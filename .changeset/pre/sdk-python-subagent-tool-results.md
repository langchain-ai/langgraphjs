---
"@langchain/langgraph-sdk": patch
---

A Python deep agent subagent's own tool results show in its subagent view while the run streams. Python names a message's event with the graph that owns it and puts the node that wrote it in `langgraph_checkpoint_ns`, and a deepagents subagent's nodes inherit the `task` call id, so the namespace filter took the subagent's tools node for a nested subagent and dropped its `ToolMessage`s. The event's own namespace now wins unless it equals `langgraph_checkpoint_ns`, which is how old JS cores name a node's messages.
