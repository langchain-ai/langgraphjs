---
"@langchain/langgraph": patch
---

streamEvents v3 `run.messages` now only includes AI messages, so human, system and other non-AI messages a node writes to state (such as the summary `HumanMessage` from summarization middleware) no longer show up there. A `ChatMessage` with the `assistant` role is still included. These messages stay on the raw `messages` channel, now labeled with their protocol role (`ai`, `human`, `system` or `tool`) instead of `ai`. `RemoveMessage` and messages with a role outside the protocol are no longer emitted on the `messages` channel.
