---
"@langchain/langgraph-sdk": patch
"@langchain/react": patch
---

`StreamOrchestrator` now sends the run as a new thread's first request, as `@langchain/react` 1.x did. A submit with no thread made the thread with `POST /threads` and started the run only once that answered, so a new chat's run started a whole round trip later than on 1.x, and later still behind a proxy or a slow `threads.create` auth handler. The submit now makes the thread's id in the browser, `onThreadId` fires at once, and the run creates the thread (`ifNotExists: "create"`) with the submit's metadata. An id a thread load found missing, such as one an app made itself, is created by its first run the same way, and a run queued behind a first run that failed before creating the thread creates it. The server's `threads.create_run` auth handler runs for such a thread instead of `threads.create`, as with 1.x. An app that sets a thread's owner only in `threads.create` has to set it in `threads.create_run` too, or in a handler that runs for every action, such as `@auth.on`, or the threads its users create have no owner. The thread watcher opens once the run has created the thread.
