---
"@langchain/langgraph-sdk": patch
---

`StreamOrchestrator` hands channel listeners each event of a main-graph subgraph once. On a server that filters by namespace (Agent Server 0.19 and later), a run's own stream carries its subgraphs, and a scope held on one, such as a panel showing it, joined the run and handed the listeners the subgraph's events a second time. The scopes' join now hands them only what the run's subagents stream, which the run's own stream leaves out.
