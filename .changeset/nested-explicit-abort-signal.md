---
"@langchain/langgraph": patch
---

fix(langgraph): respect an explicit `signal` passed to a graph invoked inside another graph's node, instead of letting the inherited parent signal replace it. Breaking out of a nested `graph.stream()` inside a node now also stops the child run, as it already does at the top level.
