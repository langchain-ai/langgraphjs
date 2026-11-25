---
"@langchain/langgraph-sdk": patch
---

`StreamOrchestrator` now shows the input of a run it joins and did not start, as soon as it joins. Such a run, started by another tab, a schedule or a server, showed its input only once its `values` arrived. A run that streams no `values`, as every run another tab starts does when `stateKeys` leaves only the messages, showed it only once the read after it landed, so its reply streamed under the turn before. The input now shows after the messages shown, from the input the run was created with, until the run's `values` or the read after it replace it. It does not show again when the head shown is one the run wrote or a message shown has the id of one of its messages. A run `@langchain/react` 1.x started still shows only once it ends.
