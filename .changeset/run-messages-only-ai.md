---
"@langchain/langgraph": patch
---

streamEvents v3 `run.messages` now only includes AI messages, so human, system and other non-AI messages a node writes to state (such as the summary `HumanMessage` from summarization middleware) no longer show up there. A `ChatMessage` with the `assistant` role is still included. These messages stay on the raw `messages` channel, now labeled with their real role instead of `ai`. `RemoveMessage` is no longer emitted on the `messages` channel.
