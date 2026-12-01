---
"@langchain/langgraph": patch
---

Messages written to a `messagesStateReducer` channel, by a node or as `StateGraph` input, get an id before they are saved, so `updates` events, saved writes and state hold the same id, and a replay, fork or resume keeps it. `StateGraph` input messages in a `DeltaChannel(messagesDeltaReducer)` channel get their ids before the input checkpoint is saved too.
