---
"@langchain/langgraph": patch
---

A node's writers now run as one step after the node. When a parallel sibling failed, the abort could land between a task's `Command` update and its goto, so the update was saved without the goto and resuming never ran the goto target. Now either all of the task's writes are saved, or none are and the task runs again on resume.
