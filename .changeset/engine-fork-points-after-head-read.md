---
"@langchain/langgraph-sdk": patch
---

`StreamOrchestrator` places the fork points of a run that streamed no `values` once the read of the thread's head after it lands, not as the run ends. Until that read lands, what the run streamed shows, and a reply streamed under its chunk id has an id the server never saved, so no step's writes held it and placing it read the messages of the newest checkpoints: about 1.9 MB on a 192-message thread and 5.3 MB on a 1,047-message one, after every run of a chat that reads `parentCheckpointId`. The fork points now come from what the head read shows, through the steps that wrote it.
