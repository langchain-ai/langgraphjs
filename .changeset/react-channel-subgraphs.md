---
"@langchain/react": patch
---

`useChannel` and `useChannelEffect` take `subgraphs: true`, which adds the events of the subgraphs below the target, nested ones included, and the `lifecycle` events of the subagents they start. A hook given a subgraph mounts only once `stream.subgraphs` lists it, so it misses what the subgraph streamed before. One hook with `subgraphs: true` on the main conversation, and one on each subagent, get every subgraph's events instead.

A channel hook on a subgraph of the main graph no longer joins the run, or reads the subgraph's history when no run streams: the run's own stream carries its events. On Agent Server 0.19 and later, that join also gave the hook each of the subgraph's events twice. A hook on a subgraph inside a subagent shares the subagent's join instead of opening another.
