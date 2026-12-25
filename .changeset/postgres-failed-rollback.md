---
"@langchain/langgraph-checkpoint-postgres": patch
---

`PostgresSaver` closes a connection it could not roll back instead of returning it to the pool. With a `query_timeout` set, a slow transaction (`deleteThread`, `prune`, `putWrites` of an interrupt, a very large `put`) can time out, and its `ROLLBACK` after it. Checkpoints saved on that connection afterwards joined the open transaction and could be lost, although `put` had resolved. The caller now also gets the error that made the transaction fail, not the one from `ROLLBACK`.
