---
"@langchain/langgraph-checkpoint": patch
---

JsonPlusSerializer now round-trips Set and Map subclasses as base Set and Map values instead of returning the inert constructor record.
