---
"@langchain/react": patch
---

`useMessageMetadata` reads the thread's history for fork points once a hook's `parentCheckpointId` is read, not as soon as the hook mounts. A hook that reads only `optimisticStatus`, such as a status on each sent message, makes no request. A chat that mounts one per message read the history on every load and after every run anyway: on a 192-message thread, 7 requests and 2.5 MB at load and 3 requests and about 2 MB after each run. A hook reads only its own message's fork point, and the history back only as far as that message, so a retry button on the last message of a long thread reads one small page instead of the whole history. Read `parentCheckpointId` while rendering, so the read starts as the component mounts: read first in a click handler, it is `undefined` on that click. The hook now gives an object for every message id, with each field `undefined` until there is metadata, and `undefined` only without a message id.
