---
"@langchain/vue": patch
"@langchain/svelte": patch
"@langchain/angular": patch
---

`useMessageMetadata` (`injectMessageMetadata` in `@langchain/angular`) gives an object for every message id, with each field `undefined` until there is metadata, as `@langchain/react`'s `useMessageMetadata` does. It is `undefined` only without a message id. Check the field you need, such as `parentCheckpointId`, not the object.
