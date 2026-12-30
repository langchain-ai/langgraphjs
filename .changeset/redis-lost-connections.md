---
"@langchain/langgraph-checkpoint-redis": patch
---

A Redis connection lost to a server restart or a network failure no longer ends the process when `fromUrl`, `fromConnString` or `fromCluster` created the client: nothing listened to its `error` events. The client reconnects, with a warning on the console for each error, and commands that were waiting for a reply reject. `fromCluster` now also tries the other root nodes when one is down, and rejects with "All the root nodes are unavailable" if none can be used; the warnings tell why. A client given to a constructor is left as it is: node-redis asks its owner to listen to its `error` events.
