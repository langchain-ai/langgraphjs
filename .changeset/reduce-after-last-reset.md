---
"@langchain/langgraph": patch
---

Apply normal message updates after the last `REMOVE_ALL_MESSAGES` marker. Duplicate IDs replace earlier messages, and removing an ID that was cleared now raises the same error as an ordinary removal of an unknown ID.
