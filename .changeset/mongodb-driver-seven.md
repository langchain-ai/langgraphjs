---
"@langchain/langgraph-checkpoint-mongodb": major
---

Upgrade the MongoDB Node.js driver from 6.x to 7.x for security fixes. Upgrade to Node.js 20.19.0 or newer before installing this release. If you construct your own `MongoClient` for the checkpointer or store, upgrade your application's `mongodb` dependency to `^7.8.0` as well. Driver 7.8 and later no longer honor `timeoutMS`; use the driver’s per-stage timeout options instead.
