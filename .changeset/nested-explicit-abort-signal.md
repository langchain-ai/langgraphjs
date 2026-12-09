---
"@langchain/langgraph": patch
---

fix(langgraph): respect an explicit `signal` passed to a graph invoked inside another graph's node, instead of letting the inherited parent signal replace it
