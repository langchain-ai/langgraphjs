---
"@langchain/langgraph-sdk": patch
---

fix(sdk): start a message over when a new run streams it again

A message that a new run streamed again, such as a tool result that a resume after `interrupt()` replays, was appended to the copy kept from the earlier run, so its content showed twice. `submit` now tells the stream manager that the run streams from its first event, as `joinStream` from the start already did, in `useStream` and in the stream orchestrators.
