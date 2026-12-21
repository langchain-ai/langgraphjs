---
"@langchain/langgraph": patch
---

fix(langgraph): stop `addConditionalEdges` from writing to `Object.prototype` when the source node name is an inherited key such as `__proto__`, and reject edges and interrupts that name inherited keys at compile time
