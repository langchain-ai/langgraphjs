---
"@langchain/langgraph-sdk": patch
---

`StreamOrchestrator`'s `trackMessageMetadata(messageId)` takes the id of the message whose fork point is wanted, as `useMessageMetadata` in `@langchain/react` passes it. While every tracker names a message, the engine reads only those messages' fork points, and the thread's history back only as far as they need, instead of every shown message's back to the oldest. A tracker without an id reads every shown message's, as before.
