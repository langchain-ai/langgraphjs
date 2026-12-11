---
"@langchain/react": patch
---

`useSuspenseStream` calls that suspend on one thread together now render once it loads. Only the first took the load they waited for, so the others started another read and suspended again on every retry, and the fallback stayed while the thread was read in a loop. They now share that read and one stream, which stays open until the last of them unmounts. A call moved to another `threadId` takes a stream of its own, and so does a call with its own `client`.

A thread that fails to load now reaches the error boundary after one read, instead of being read again in a loop behind the fallback. A retry of the boundary within a second shows the same error, and a later one reads the thread again.
