---
"@langchain/langgraph-checkpoint-redis": patch
---

`RedisStore.put()` and `delete()` now reject when Redis fails to look up or delete the stored item, for example after a lost connection or on a read-only replica. Before, they hid the error: `delete()` resolved with the item still stored, and `put()` added a second copy of it. The same happened on every call under namespace labels such as `user:123`, whose lookup was a syntax error; items under those labels are now replaced and deleted, with all the copies that earlier versions left of them. `getStatistics()` rejects too when it can't count the vectors, instead of reporting 0, and a read when it can't refresh the TTL of an item's vector
