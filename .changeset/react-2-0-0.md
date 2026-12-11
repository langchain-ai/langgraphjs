---
"@langchain/react": major
---

`@langchain/react` 2.0 keeps 1.x's hooks, their names and their arguments, and runs them on the Agent Server's run streams instead of the event streaming protocol 1.x used. Most apps upgrade by changing the version.

- Removed: the media hooks (`useAudio`, `useImages`, `useVideo`, `useFiles`, `useMediaURL`, `useAudioPlayer`, `useVideoPlayer`), `useExtension`, `useProjection`, the WebSocket transport and custom adapters. Media is read from a message's content, custom events arrive on the `custom` channel, the stream goes over server-sent events, and a custom backend passes a `transport`.
- Works differently: a message sent during a run waits for it, the queue lives on the server, and `stop()` also cancels runs the page didn't start, among others.
- New: `stream.hydrate()`, `command`, `interruptBefore` and `interruptAfter` on `submit()`, and callbacks that read the latest render.

2.0.0 depends on `@langchain/langgraph-sdk` 1.18.0 exactly. It works with any Agent Server, `langgraph dev` included. Its full behavior needs Agent Server 0.19 or later: each subagent panel streams only its own subagent, and a reload joins a running run without replaying it.

The migration guide lists every change a 1.x app may notice, and how to move: https://github.com/langchain-ai/langgraphjs/blob/@langchain/react@2.0.0/libs/sdk-react/docs/v2-migration.md
