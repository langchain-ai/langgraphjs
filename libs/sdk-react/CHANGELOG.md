# @langchain/react

## 2.1.1

### Patch Changes

- Updated dependencies [[`cf5894b`](https://github.com/langchain-ai/langgraphjs/commit/cf5894b7ce658891f83fb0ca9ecacdcfb0c63d6b)]:
  - @langchain/langgraph-sdk@1.18.3

## 2.1.0

### Minor Changes

- [#3587](https://github.com/langchain-ai/langgraphjs/pull/3587) [`fee65d6`](https://github.com/langchain-ai/langgraphjs/commit/fee65d647ff5c03355413a63dbc201a10bca9c8d) Thanks [@eliornl](https://github.com/eliornl)! - `useChannel` and `useChannelEffect` take `subgraphs: true`, which adds the events of the subgraphs below the target, nested ones included, and the `lifecycle` events of the subagents they start. A hook given a subgraph mounts only once `stream.subgraphs` lists it, so it misses what the subgraph streamed before. One hook with `subgraphs: true` on the main conversation, and one on each subagent, get every subgraph's events instead.
  
  A channel hook on a subgraph of the main graph no longer joins the run, or reads the subgraph's history when no run streams: the run's own stream carries its events. On Agent Server 0.19 and later, that join also gave the hook each of the subgraph's events twice. A hook on a subgraph inside a subagent shares the subagent's join instead of opening another.

### Patch Changes

- Updated dependencies [[`fee65d6`](https://github.com/langchain-ai/langgraphjs/commit/fee65d647ff5c03355413a63dbc201a10bca9c8d), [`d10f8a7`](https://github.com/langchain-ai/langgraphjs/commit/d10f8a78ef3e711e57841a0ab2847f5e2ddc6840)]:
  - @langchain/langgraph-sdk@1.18.2

## 2.0.1

### Patch Changes

- Updated dependencies [[`a7fd11b`](https://github.com/langchain-ai/langgraphjs/commit/a7fd11b091b33a6cba8bbfc42a3938dca060053c)]:
  - @langchain/langgraph-sdk@1.18.1

## 2.0.0

### Major Changes

- [#3580](https://github.com/langchain-ai/langgraphjs/pull/3580) [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589) Thanks [@eliornl](https://github.com/eliornl)! - `@langchain/react` 2.0 keeps 1.x's hooks, their names and their arguments, and runs them on the Agent Server's run streams instead of the event streaming protocol 1.x used. Most apps upgrade by changing the version.
  
  - Removed: the media hooks (`useAudio`, `useImages`, `useVideo`, `useFiles`, `useMediaURL`, `useAudioPlayer`, `useVideoPlayer`), `useExtension`, `useProjection`, the WebSocket transport and custom adapters. Media is read from a message's content, custom events arrive on the `custom` channel, the stream goes over server-sent events, and a custom backend passes a `transport`.
  - Works differently: a message sent during a run waits for it, the queue lives on the server, and `stop()` also cancels runs the page didn't start, among others.
  - New: `stream.hydrate()`, `command`, `interruptBefore` and `interruptAfter` on `submit()`, and callbacks that read the latest render.
  
  2.0.0 depends on `@langchain/langgraph-sdk` 1.18.0 exactly. It works with any Agent Server, `langgraph dev` included. Its full behavior needs Agent Server 0.19 or later: each subagent panel streams only its own subagent, and a reload joins a running run without replaying it.
  
  The migration guide lists every change a 1.x app may notice, and how to move: https://github.com/langchain-ai/langgraphjs/blob/@langchain/react@2.0.0/libs/sdk-react/docs/v2-migration.md

### Minor Changes

- [#3580](https://github.com/langchain-ai/langgraphjs/pull/3580) [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589) Thanks [@eliornl](https://github.com/eliornl)! - Add `ThreadCacheProvider`. Every `useStream` and `useSuspenseStream` inside it shows a thread opened again from its last read at once, while it is read again. Wrap the part of the app whose streams read the same server as the same user, and key the provider by that user. See "Showing a reopened thread at once" in the `useStream` guide.

### Patch Changes

- [#3580](https://github.com/langchain-ai/langgraphjs/pull/3580) [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589) Thanks [@eliornl](https://github.com/eliornl)! - `StreamOrchestrator` now sends the run as a new thread's first request, as `@langchain/react` 1.x did. A submit with no thread made the thread with `POST /threads` and started the run only once that answered, so a new chat's run started a whole round trip later than on 1.x, and later still behind a proxy or a slow `threads.create` auth handler. The submit now makes the thread's id in the browser, `onThreadId` fires at once, and the run creates the thread (`ifNotExists: "create"`) with the submit's metadata. An id a thread load found missing, such as one an app made itself, is created by its first run the same way, and a run queued behind a first run that failed before creating the thread creates it. The server's `threads.create_run` auth handler runs for such a thread instead of `threads.create`, as with 1.x. An app that sets a thread's owner only in `threads.create` has to set it in `threads.create_run` too, or in a handler that runs for every action, such as `@auth.on`, or the threads its users create have no owner. The thread watcher opens once the run has created the thread.

- [#3580](https://github.com/langchain-ai/langgraphjs/pull/3580) [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589) Thanks [@eliornl](https://github.com/eliornl)! - `seedToolCallsFromMessages` and `reconcileToolCallsFromMessages` now index tool calls by id in a single pass instead of copying the array on each call, and cache parsed `ToolMessage` outputs per message instance. `toolCallsOf` in `@langchain/react` reuses previously parsed `ToolMessage` instances across `values` refreshes when `id`, `status`, and `content` match, avoiding repeated full-history `JSON.parse` and `JSON.stringify` work.

- [#3580](https://github.com/langchain-ai/langgraphjs/pull/3580) [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589) Thanks [@eliornl](https://github.com/eliornl)! - A tool call with no result shows as `"incomplete"` once no run can answer it: after its run stopped or failed, while its run waits on an interrupt, and while a later turn runs. It shows as `"running"` while a run streams its turn, while a thread load hasn't ruled out a run still going, including a thread `ThreadCacheProvider` shows at once, and while the page runs it as a headless tool. A subagent's tool calls show as `"running"` only while the main conversation's `task` call that started it, or the subagent it's nested in, does. Tool calls keep their identity when only whether a run is streaming changes.

- [#3580](https://github.com/langchain-ai/langgraphjs/pull/3580) [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589) Thanks [@eliornl](https://github.com/eliornl)! - `useStream` shows a JS graph's tool results while the run streams, instead of leaving its tool calls running until the thread is read again.

- [#3580](https://github.com/langchain-ai/langgraphjs/pull/3580) [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589) Thanks [@eliornl](https://github.com/eliornl)! - `useMessageMetadata` reads the thread's history for fork points once a hook's `parentCheckpointId` is read, not as soon as the hook mounts. A hook that reads only `optimisticStatus`, such as a status on each sent message, makes no request. A chat that mounts one per message read the history on every load and after every run anyway: on a 192-message thread, 7 requests and 2.5 MB at load and 3 requests and about 2 MB after each run. A hook reads only its own message's fork point, and the history back only as far as that message, so a retry button on the last message of a long thread reads one small page instead of the whole history. Read `parentCheckpointId` while rendering, so the read starts as the component mounts: read first in a click handler, it is `undefined` on that click. The hook now gives an object for every message id, with each field `undefined` until there is metadata, and `undefined` only without a message id.

- [#3580](https://github.com/langchain-ai/langgraphjs/pull/3580) [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589) Thanks [@eliornl](https://github.com/eliornl)! - `useStream`'s subagent views show a Python deep agent subagent's tool results while the run streams, instead of leaving its tool calls running.

- [#3580](https://github.com/langchain-ai/langgraphjs/pull/3580) [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589) Thanks [@eliornl](https://github.com/eliornl)! - A subagent in `stream.subagents` with no result shows the new status `"incomplete"` once no run streams that could give it one: on a loaded thread whose run ended before the subagent returned, while a later turn runs, while its run waits on an interrupt, and after `stop({ cancel: false })`. It showed `"running"` for good. A subagent with no result takes its `task` tool call's status, so a run that resumes it makes it `"running"` again, and a later read of the thread that has its result makes it `"complete"`.

- [#3580](https://github.com/langchain-ai/langgraphjs/pull/3580) [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589) Thanks [@eliornl](https://github.com/eliornl)! - `useSuspenseStream` calls that suspend on one thread together now render once it loads. Only the first took the load they waited for, so the others started another read and suspended again on every retry, and the fallback stayed while the thread was read in a loop. They now share that read and one stream, which stays open until the last of them unmounts. A call moved to another `threadId` takes a stream of its own, and so does a call with its own `client`.
  
  A thread that fails to load now reaches the error boundary after one read, instead of being read again in a loop behind the fallback. A retry of the boundary within a second shows the same error, and a later one reads the thread again.
- Updated dependencies [[`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589)]:
  - @langchain/langgraph-sdk@1.18.0

## 1.3.1

### Patch Changes

- Updated dependencies [[`180e295`](https://github.com/langchain-ai/langgraphjs/commit/180e295a1e4a8c4bebd68bd835c0de4318b59643), [`fefb2be`](https://github.com/langchain-ai/langgraphjs/commit/fefb2be59ae81f271e54ad459df15591da97af00), [`97bda4f`](https://github.com/langchain-ai/langgraphjs/commit/97bda4f7523ad8e463d2ea55a1621b99d43e13ed), [`7128305`](https://github.com/langchain-ai/langgraphjs/commit/7128305a8e6af0af3e5596727bda6169d29ff542), [`84ecc9c`](https://github.com/langchain-ai/langgraphjs/commit/84ecc9ca633057d0f913d2ad2565702c259163f8)]:
  - @langchain/langgraph-sdk@1.17.1

## 1.3.0

### Minor Changes

- [#3370](https://github.com/langchain-ai/langgraphjs/pull/3370) [`77bf3db`](https://github.com/langchain-ai/langgraphjs/commit/77bf3db1b81e7f30d341e4e8bc56d264e41cb341) Thanks [@richardscarrott](https://github.com/richardscarrott)! - `useStream` accepts `stateKeys`, the `values` keys your UI reads. Opening a thread then sends `select` on `GET /threads/{thread_id}/state` for those keys, the messages key, and the top-level fields the hook reads itself, so the server can skip the rest of the state. `stream.values` contains only those keys plus the messages key, after loading and while a run streams, including on a server that ignores `select`. A custom adapter's `getState` receives `{ select }`, and `HttpAgentServerAdapter` forwards it. Without `stateKeys`, nothing changes.

### Patch Changes

- Updated dependencies [[`74c6edd`](https://github.com/langchain-ai/langgraphjs/commit/74c6edd9768e0312425af544fd505a543a0a0370), [`62e40b9`](https://github.com/langchain-ai/langgraphjs/commit/62e40b998f769ccf9d872d394d2fd3d6796a0ddf), [`cfa7a37`](https://github.com/langchain-ai/langgraphjs/commit/cfa7a373229d6d215395ccdfcb52dfadc28fb12e), [`feb9832`](https://github.com/langchain-ai/langgraphjs/commit/feb9832ee5c1438f5f403afa9e00b0d9ce6b934f), [`fd10c3a`](https://github.com/langchain-ai/langgraphjs/commit/fd10c3a2c7c1b4d4e6d4339c32a546b44385af89), [`6033cc7`](https://github.com/langchain-ai/langgraphjs/commit/6033cc746bebf962cb0120e06499a838a512bac3), [`abea7e8`](https://github.com/langchain-ai/langgraphjs/commit/abea7e8b42d1a9a38bb5a07c66228798e068f1d5), [`a9dc990`](https://github.com/langchain-ai/langgraphjs/commit/a9dc9907bad977259687dfa467d0e0fd6809d10f), [`6d8d5fd`](https://github.com/langchain-ai/langgraphjs/commit/6d8d5fd0dcb53e385b48a5e6a0bc044722fea68f), [`4cef0cc`](https://github.com/langchain-ai/langgraphjs/commit/4cef0cca4315150b8c49757d3b82533eb138b6c8), [`7eb96bc`](https://github.com/langchain-ai/langgraphjs/commit/7eb96bceed9f0814921101110dc2c594bb816e66), [`09e4351`](https://github.com/langchain-ai/langgraphjs/commit/09e4351a78bed1487c245d0bf5a9b0693937151d), [`b2bc8eb`](https://github.com/langchain-ai/langgraphjs/commit/b2bc8eb322c869825e82d68186caf1c9424e8fc2), [`82a7d07`](https://github.com/langchain-ai/langgraphjs/commit/82a7d070eff81a653d2b292ef5e2ad8169e91555), [`dd0c346`](https://github.com/langchain-ai/langgraphjs/commit/dd0c346df9f77446f0fd61491fa1a45970ae1cdf), [`6cf515f`](https://github.com/langchain-ai/langgraphjs/commit/6cf515ff63a29a90e8c3220b36c2727f1b0db856), [`99b9dde`](https://github.com/langchain-ai/langgraphjs/commit/99b9dde5a75cbbd3a2fa72c2014f38fbad053d1b), [`e337917`](https://github.com/langchain-ai/langgraphjs/commit/e3379170d2bdea6b603949e83475f01024e7c3c3), [`77bf3db`](https://github.com/langchain-ai/langgraphjs/commit/77bf3db1b81e7f30d341e4e8bc56d264e41cb341)]:
  - @langchain/langgraph-sdk@1.17.0

## 1.2.14

### Patch Changes

- Updated dependencies [[`c3c2c56`](https://github.com/langchain-ai/langgraphjs/commit/c3c2c56b6b1eaaa2f2338cded1f2ff501169e646), [`7c28214`](https://github.com/langchain-ai/langgraphjs/commit/7c28214376f5bc7bb88903130e066f08dec7ea21), [`f9bad09`](https://github.com/langchain-ai/langgraphjs/commit/f9bad0936380e2cabb9614ad3220bfe6f01ea98e), [`3f15c7c`](https://github.com/langchain-ai/langgraphjs/commit/3f15c7cddf8832c841cdbd0db74f7218f747f1cf), [`c354854`](https://github.com/langchain-ai/langgraphjs/commit/c354854a9afd835837dad53d8443be944e9c400a), [`13c9590`](https://github.com/langchain-ai/langgraphjs/commit/13c9590a75bad3d0f653b22ec8dca5c344014d8d), [`bd2c46c`](https://github.com/langchain-ai/langgraphjs/commit/bd2c46c3a8167f1e71357ca59a26f9944d49ed44), [`6aec378`](https://github.com/langchain-ai/langgraphjs/commit/6aec378fdc74450f225482f61d865ad0951ce082), [`bbbc710`](https://github.com/langchain-ai/langgraphjs/commit/bbbc710910925151c9764e0041b5ef16490073b1), [`1adb1ec`](https://github.com/langchain-ai/langgraphjs/commit/1adb1ec6f6ae9ec7e4a7e66131309007211c2992), [`737e53b`](https://github.com/langchain-ai/langgraphjs/commit/737e53b1d8f613e8844764b0f2f7c012e548a15c), [`eb174a8`](https://github.com/langchain-ai/langgraphjs/commit/eb174a85b006c3b71626c9fb1edd2b4fdbd2cbbe), [`679a50f`](https://github.com/langchain-ai/langgraphjs/commit/679a50ff435cd1deb8482415c60d3a86e1e66f3a), [`75297cb`](https://github.com/langchain-ai/langgraphjs/commit/75297cbffc1eeb95ec183d82decf7c3f324cc54d), [`e2e196e`](https://github.com/langchain-ai/langgraphjs/commit/e2e196e9122bd56abfa2279c93763453da6e8b76), [`d685e95`](https://github.com/langchain-ai/langgraphjs/commit/d685e95fbd025de69d7a51bce5b45e7ead724b61), [`c8a9c7d`](https://github.com/langchain-ai/langgraphjs/commit/c8a9c7de5f2c57362094815ab3024e133834ee91)]:
  - @langchain/langgraph-sdk@1.16.0

## 1.2.13

### Patch Changes

- Updated dependencies [[`0398106`](https://github.com/langchain-ai/langgraphjs/commit/03981062e9010b7454b8e9e290455d9d96306db9), [`5e70fcf`](https://github.com/langchain-ai/langgraphjs/commit/5e70fcf1dcde1d173513139ee3e3eece14d57a95), [`e76a53e`](https://github.com/langchain-ai/langgraphjs/commit/e76a53e7a2c659ff3f63bc26ebb054338968e2ba), [`dcbe966`](https://github.com/langchain-ai/langgraphjs/commit/dcbe966ed9a8487806d3ce6afd93b986611499b5), [`dcbe966`](https://github.com/langchain-ai/langgraphjs/commit/dcbe966ed9a8487806d3ce6afd93b986611499b5)]:
  - @langchain/langgraph-sdk@1.15.0

## 1.2.12

### Patch Changes

- Updated dependencies [[`c7861c1`](https://github.com/langchain-ai/langgraphjs/commit/c7861c127acf981a01b1745690018f942e1226ba), [`95ce066`](https://github.com/langchain-ai/langgraphjs/commit/95ce066af5a71c7ad114ccc538fd02dae300561a), [`fe93dbe`](https://github.com/langchain-ai/langgraphjs/commit/fe93dbed0ea371a0a9b6c7fdf33fa458ff1900fa), [`ebf99fe`](https://github.com/langchain-ai/langgraphjs/commit/ebf99fe6a403cb119d36d117cfc82b9111c8111b), [`5d1ceb0`](https://github.com/langchain-ai/langgraphjs/commit/5d1ceb0016cf8a5304c75554c99d3d79f81470ac), [`fe93dbe`](https://github.com/langchain-ai/langgraphjs/commit/fe93dbed0ea371a0a9b6c7fdf33fa458ff1900fa)]:
  - @langchain/langgraph-sdk@1.14.0

## 1.2.11

### Patch Changes

- Updated dependencies [[`caa5c53`](https://github.com/langchain-ai/langgraphjs/commit/caa5c53a65b0d0cce2a597167087f1bf9b170437), [`75deb9a`](https://github.com/langchain-ai/langgraphjs/commit/75deb9a65b7e3254429ec193db35953b69ad605c), [`5ef8ba8`](https://github.com/langchain-ai/langgraphjs/commit/5ef8ba8cad1b3638d9f0bba2f2db58db7dcfaa33), [`08f6d06`](https://github.com/langchain-ai/langgraphjs/commit/08f6d069af8a51f913a63990bec31f0fe985b5f7), [`d955450`](https://github.com/langchain-ai/langgraphjs/commit/d9554503a7ccef99f46474831ec93ed1c527ca57), [`2f42fb1`](https://github.com/langchain-ai/langgraphjs/commit/2f42fb196d840931f11a4da114f030f3ba4a90fe), [`7209193`](https://github.com/langchain-ai/langgraphjs/commit/7209193a2b7f5f9275780953d92ebc454c8550d4)]:
  - @langchain/langgraph-sdk@1.13.0

## 1.2.10

### Patch Changes

- [#3162](https://github.com/langchain-ai/langgraphjs/pull/3162) [`228fe14`](https://github.com/langchain-ai/langgraphjs/commit/228fe14f088d5c947389fb436818075292270652) Thanks [@eliornl](https://github.com/eliornl)! - Effects replayed by StrictMode, Fast Refresh or `<Activity>` no longer run a pending headless tool twice in `useStream`; the hook now forgets which tool calls it ran only when the `threadId` option changes.
- Updated dependencies [[`2f7b082`](https://github.com/langchain-ai/langgraphjs/commit/2f7b082df1fdf18122e41dead7cce7cda3c7fb6a), [`60bf21d`](https://github.com/langchain-ai/langgraphjs/commit/60bf21d7ab897a94d652a0258df6896b3ed0bfdb)]:
  - @langchain/langgraph-sdk@1.12.10

## 1.2.9

### Patch Changes

- Updated dependencies [[`e0109cb`](https://github.com/langchain-ai/langgraphjs/commit/e0109cb5711f42c8c4986a61967d2a7634a4ef0a), [`b5f96bd`](https://github.com/langchain-ai/langgraphjs/commit/b5f96bdac43542a053a80cb4b056d710cf46393c), [`3aa46f1`](https://github.com/langchain-ai/langgraphjs/commit/3aa46f1075a7a2975461dc4b42f86867def9a139), [`a181b4d`](https://github.com/langchain-ai/langgraphjs/commit/a181b4d95501a41b949e1f9f1dea9ed055a50147), [`5e7fa49`](https://github.com/langchain-ai/langgraphjs/commit/5e7fa49a0c3bfa3c68aff4e982483f098062ba8e), [`204fc6f`](https://github.com/langchain-ai/langgraphjs/commit/204fc6fa7c5d6c427a2a85f6ec5c6219afac5efc), [`918f958`](https://github.com/langchain-ai/langgraphjs/commit/918f958768c69d952769fcb979844490b7b40ded), [`3c632fa`](https://github.com/langchain-ai/langgraphjs/commit/3c632fa2aa2d7e35f2540f556d8318f157ebe306), [`a73261d`](https://github.com/langchain-ai/langgraphjs/commit/a73261dd575f4a8a84058a241cd60ccabdb08ccf), [`b5f96bd`](https://github.com/langchain-ai/langgraphjs/commit/b5f96bdac43542a053a80cb4b056d710cf46393c), [`b5f96bd`](https://github.com/langchain-ai/langgraphjs/commit/b5f96bdac43542a053a80cb4b056d710cf46393c), [`b5f96bd`](https://github.com/langchain-ai/langgraphjs/commit/b5f96bdac43542a053a80cb4b056d710cf46393c), [`b5f96bd`](https://github.com/langchain-ai/langgraphjs/commit/b5f96bdac43542a053a80cb4b056d710cf46393c), [`2965bc1`](https://github.com/langchain-ai/langgraphjs/commit/2965bc1083945c16f38cdc9ef427991d7af11ff6)]:
  - @langchain/langgraph-sdk@1.12.9

## 1.2.8

### Patch Changes

- Updated dependencies [[`f3dfbb2`](https://github.com/langchain-ai/langgraphjs/commit/f3dfbb2c3f6c4ff5d30aceca027ab19fca021bde)]:
  - @langchain/langgraph-sdk@1.12.8

## 1.2.7

### Patch Changes

- Updated dependencies [[`2b982b6`](https://github.com/langchain-ai/langgraphjs/commit/2b982b6cb4fbdf1493a40994660b1c7df97963aa)]:
  - @langchain/langgraph-sdk@1.12.7

## 1.2.6

### Patch Changes

- Updated dependencies [[`a17f609`](https://github.com/langchain-ai/langgraphjs/commit/a17f6098a853d1051c810f2c8dffa15e4de8f083)]:
  - @langchain/langgraph-sdk@1.12.6

## 1.2.5

### Patch Changes

- Updated dependencies [[`2e1fe5b`](https://github.com/langchain-ai/langgraphjs/commit/2e1fe5b3fffd87b2f7ba260da3726a2c03c2f72f), [`0acf88d`](https://github.com/langchain-ai/langgraphjs/commit/0acf88db9fdc6441c8b3a162b7a328b9b91e115e), [`9cc54cc`](https://github.com/langchain-ai/langgraphjs/commit/9cc54cce575ae00deb0bb5946aa457f44f485427), [`4690a5b`](https://github.com/langchain-ai/langgraphjs/commit/4690a5b9a59f4f96790fdce45160f744272ca054)]:
  - @langchain/langgraph-sdk@1.12.5

## 1.2.4

### Patch Changes

- Updated dependencies [[`1631fd8`](https://github.com/langchain-ai/langgraphjs/commit/1631fd895723c4553345ceb5d9fc425b68bda959)]:
  - @langchain/langgraph-sdk@1.12.4

## 1.2.3

### Patch Changes

- Updated dependencies [[`218ea20`](https://github.com/langchain-ai/langgraphjs/commit/218ea2040b81edf7427ee1fd0517ee5a07311019)]:
  - @langchain/langgraph-sdk@1.12.3

## 1.2.2

### Patch Changes

- Updated dependencies [[`413a9c7`](https://github.com/langchain-ai/langgraphjs/commit/413a9c77b647202ac87ce53a61de1e6f7a26e796), [`67cfdd2`](https://github.com/langchain-ai/langgraphjs/commit/67cfdd2cca7c752561cbb37675573d7004bba222)]:
  - @langchain/langgraph-sdk@1.12.2

## 1.2.1

### Patch Changes

- Updated dependencies [[`cca4806`](https://github.com/langchain-ai/langgraphjs/commit/cca48067b78fa9e3dc632c02a3431e74ff3f91b1), [`7343768`](https://github.com/langchain-ai/langgraphjs/commit/7343768628570b864dc50f25d0f2b38bf825ccb8)]:
  - @langchain/langgraph-sdk@1.12.1

## 1.2.0

### Minor Changes

- [#2848](https://github.com/langchain-ai/langgraphjs/pull/2848) [`7a12289`](https://github.com/langchain-ai/langgraphjs/commit/7a12289df4ed6441171ec393da4ccfccd98d69e8) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - `useStream`'s `"enqueue"` multitask strategy can now be backed by real, durable server-side runs instead of an in-memory client-only queue.
  
  Pass `queue: "server"` to opt in; it defaults to `"local"`, so existing usage is unaffected. `"server"` requires the backend behind `apiUrl` to implement the Runs REST endpoints (`POST`/`GET /threads/{thread_id}/runs`, `POST /threads/{thread_id}/runs/{run_id}/cancel`), not just streaming/commands. Queued submissions then persist across reloads and are visible to other sessions, and `cancelQueued`/`clearQueue` cancel them server-side too.
  
  Not supported with a custom `AgentServerAdapter` transport — `queue` only applies to the built-in transport.

### Patch Changes

- Updated dependencies [[`7a12289`](https://github.com/langchain-ai/langgraphjs/commit/7a12289df4ed6441171ec393da4ccfccd98d69e8)]:
  - @langchain/langgraph-sdk@1.12.0

## 1.2.0-rc.0

### Minor Changes

- [#2848](https://github.com/langchain-ai/langgraphjs/pull/2848) [`7a12289`](https://github.com/langchain-ai/langgraphjs/commit/7a12289df4ed6441171ec393da4ccfccd98d69e8) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - `useStream`'s `"enqueue"` multitask strategy can now be backed by real, durable server-side runs instead of an in-memory client-only queue.
  
  Pass `queue: "server"` to opt in; it defaults to `"local"`, so existing usage is unaffected. `"server"` requires the backend behind `apiUrl` to implement the Runs REST endpoints (`POST`/`GET /threads/{thread_id}/runs`, `POST /threads/{thread_id}/runs/{run_id}/cancel`), not just streaming/commands. Queued submissions then persist across reloads and are visible to other sessions, and `cancelQueued`/`clearQueue` cancel them server-side too.
  
  Not supported with a custom `AgentServerAdapter` transport — `queue` only applies to the built-in transport.

### Patch Changes

- Updated dependencies [[`7a12289`](https://github.com/langchain-ai/langgraphjs/commit/7a12289df4ed6441171ec393da4ccfccd98d69e8)]:
  - @langchain/langgraph-sdk@1.12.0-rc.0

## 1.1.2

### Patch Changes

- Updated dependencies [[`0284323`](https://github.com/langchain-ai/langgraphjs/commit/0284323b2d8457bd830ea987e93f03ebee8370ce)]:
  - @langchain/langgraph-sdk@1.11.2

## 1.1.1

### Patch Changes

- Updated dependencies [[`e75f6a0`](https://github.com/langchain-ai/langgraphjs/commit/e75f6a08e96f65d201a0bb501a97e00bcffe83a2)]:
  - @langchain/langgraph-sdk@1.11.1

## 1.1.0

### Minor Changes

- [#2831](https://github.com/langchain-ai/langgraphjs/pull/2831) [`3234c69`](https://github.com/langchain-ai/langgraphjs/commit/3234c69530416e2709bf54c53472e640864e7de4) Thanks [@ramon-langchain](https://github.com/ramon-langchain)! - Expose connection lifecycle callbacks for built-in streaming transports.
  
  `onConnected` runs after the initial SSE or WebSocket connection becomes usable and after every successful reconnect. Its payload distinguishes an `initial` connection from a `reconnected` connection and includes the reconnect attempt number.
  
  `onReconnect` now also receives the scheduled `delayMs`, allowing applications to display accurate retry state before the next connection attempt. React, Vue, Svelte, and Angular stream hooks forward both callbacks.

### Patch Changes

- Updated dependencies [[`3234c69`](https://github.com/langchain-ai/langgraphjs/commit/3234c69530416e2709bf54c53472e640864e7de4), [`3234c69`](https://github.com/langchain-ai/langgraphjs/commit/3234c69530416e2709bf54c53472e640864e7de4), [`11a4535`](https://github.com/langchain-ai/langgraphjs/commit/11a4535762b04f8f28cc98eb7b1e4b682b69e91a), [`2fab6fd`](https://github.com/langchain-ai/langgraphjs/commit/2fab6fda74714cd792fed24e5416cec66fdbc105), [`4fc118f`](https://github.com/langchain-ai/langgraphjs/commit/4fc118fcde8fd6d977c03c8a0a7071912df1873a), [`db4bdad`](https://github.com/langchain-ai/langgraphjs/commit/db4bdad61ddfc6c1113269b131ac2efde3eecf69), [`55fa26b`](https://github.com/langchain-ai/langgraphjs/commit/55fa26be9290fbd89a6e0acb232f04cbc6dedb22)]:
  - @langchain/langgraph-sdk@1.11.0

## 1.0.36-rc.2

### Patch Changes

- Updated dependencies [[`4fc118f`](https://github.com/langchain-ai/langgraphjs/commit/4fc118fcde8fd6d977c03c8a0a7071912df1873a), [`db4bdad`](https://github.com/langchain-ai/langgraphjs/commit/db4bdad61ddfc6c1113269b131ac2efde3eecf69)]:
  - @langchain/langgraph-sdk@1.10.3-rc.2

## 1.0.36-rc.1

### Patch Changes

- Updated dependencies [[`11a4535`](https://github.com/langchain-ai/langgraphjs/commit/11a4535762b04f8f28cc98eb7b1e4b682b69e91a), [`55fa26b`](https://github.com/langchain-ai/langgraphjs/commit/55fa26be9290fbd89a6e0acb232f04cbc6dedb22)]:
  - @langchain/langgraph-sdk@1.10.3-rc.1

## 1.0.36-rc.0

### Patch Changes

- Updated dependencies [[`2fab6fd`](https://github.com/langchain-ai/langgraphjs/commit/2fab6fda74714cd792fed24e5416cec66fdbc105)]:
  - @langchain/langgraph-sdk@1.10.3-rc.0

## 1.0.35

### Patch Changes

- [#2780](https://github.com/langchain-ai/langgraphjs/pull/2780) [`ac72c3d`](https://github.com/langchain-ai/langgraphjs/commit/ac72c3d270bc491f4a73abab4e3058ff090987c2) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(sdk): keep stream.interrupts truthful after sequential multi-interrupt resume

  Locally-resolved interrupt ids are no longer permanently suppressed: live
  `input.requested` events after the resume barrier can reappear, and a
  post-resume reconcile against `threads.getState().tasks[].interrupts`
  restores siblings the server still has pending. Prevents a stale-empty
  `stream.interrupts` from driving a free-text `submit()` into an ambiguous
  `Command(resume=…)` when multiple interrupts remain.

- Updated dependencies [[`3d0bc90`](https://github.com/langchain-ai/langgraphjs/commit/3d0bc90635fa4748d14a4bedb1289448f18a9e92), [`ac72c3d`](https://github.com/langchain-ai/langgraphjs/commit/ac72c3d270bc491f4a73abab4e3058ff090987c2)]:
  - @langchain/langgraph-sdk@1.10.2

## 1.0.34

### Patch Changes

- Updated dependencies [[`dd287b4`](https://github.com/langchain-ai/langgraphjs/commit/dd287b4c872db094e2fbc87e685da005a6ccdb90)]:
  - @langchain/langgraph-sdk@1.10.1

## 1.0.33

### Patch Changes

- Updated dependencies [[`f8bdf16`](https://github.com/langchain-ai/langgraphjs/commit/f8bdf16d4fe23a79e945ea5dc6f86bbf09abb77d), [`cef10ab`](https://github.com/langchain-ai/langgraphjs/commit/cef10ab35cefea12c36a8864cdf12f51c7553975)]:
  - @langchain/langgraph-sdk@1.10.0

## 1.0.32

### Patch Changes

- Updated dependencies [[`7b0fd47`](https://github.com/langchain-ai/langgraphjs/commit/7b0fd47287eb841d8f1068de93b46f49cab3c04d)]:
  - @langchain/langgraph-sdk@1.9.31

## 1.0.31

### Patch Changes

- Updated dependencies [[`3ce9f8d`](https://github.com/langchain-ai/langgraphjs/commit/3ce9f8d11dd64b1d091a25162603c49e6f4a426f), [`51b4202`](https://github.com/langchain-ai/langgraphjs/commit/51b42020f7c730a15193aa907056881e3d961924), [`a86f813`](https://github.com/langchain-ai/langgraphjs/commit/a86f813954e010fbf30711c37baa5c53444613d5)]:
  - @langchain/langgraph-sdk@1.9.30

## 1.0.30

### Patch Changes

- [#2676](https://github.com/langchain-ai/langgraphjs/pull/2676) [`b3c1ceb`](https://github.com/langchain-ai/langgraphjs/commit/b3c1ceb2cc16dcb15e7a9c1178fe6ddb98e5a93f) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(sdk): resolve respond() namespace from interrupt id

  When callers pass `{ interruptId }` without `namespace`, look the
  namespace up on `thread.interrupts` instead of defaulting to root.

- Updated dependencies [[`f9c0e88`](https://github.com/langchain-ai/langgraphjs/commit/f9c0e885e25149fe614d7d2002c884b80ab54484), [`3958305`](https://github.com/langchain-ai/langgraphjs/commit/3958305d3ee89419abc496f28602cf4b38f2a6b3), [`4c0fd78`](https://github.com/langchain-ai/langgraphjs/commit/4c0fd78485e1778234ddb56c7579f8d823946f18), [`5be518f`](https://github.com/langchain-ai/langgraphjs/commit/5be518fe18f2497a28957dfec85522997e6df4f3), [`b3c1ceb`](https://github.com/langchain-ai/langgraphjs/commit/b3c1ceb2cc16dcb15e7a9c1178fe6ddb98e5a93f)]:
  - @langchain/langgraph-sdk@1.9.29

## 1.0.29

### Patch Changes

- Updated dependencies [[`cf2407a`](https://github.com/langchain-ai/langgraphjs/commit/cf2407a31657a8308312873a13863f496b34f3ca), [`82a320f`](https://github.com/langchain-ai/langgraphjs/commit/82a320faf6876238f8bac8aa6a7c593bef2be061)]:
  - @langchain/langgraph-sdk@1.9.28

## 1.0.28

### Patch Changes

- Updated dependencies [[`fa4658c`](https://github.com/langchain-ai/langgraphjs/commit/fa4658c79489eb5fb3e38744c34a6f5bf2373831)]:
  - @langchain/langgraph-sdk@1.9.27

## 1.0.27

### Patch Changes

- [#2605](https://github.com/langchain-ai/langgraphjs/pull/2605) [`f326b89`](https://github.com/langchain-ai/langgraphjs/commit/f326b89365043bfa846e0b428564bcafafab4aaa) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(sdk): keep SSE reconnect enabled with custom fetch

  Auth/proxy fetch shims previously forced `maxReconnectAttempts: 0`, so HITL waits that lost `/stream/events` (e.g. `ERR_QUIC_PROTOCOL_ERROR`) never recovered and left `respond()`/`submit()` spinning. Fail-fast test mocks should pass `maxReconnectAttempts: 0` explicitly. Also plumbs reconnect options through framework `useStream` bindings.

- Updated dependencies [[`f326b89`](https://github.com/langchain-ai/langgraphjs/commit/f326b89365043bfa846e0b428564bcafafab4aaa), [`c201256`](https://github.com/langchain-ai/langgraphjs/commit/c201256b27d55c9aa333d3d15f6ec16c2fd7de9b)]:
  - @langchain/langgraph-sdk@1.9.26

## 1.0.26

### Patch Changes

- Updated dependencies [[`0558e47`](https://github.com/langchain-ai/langgraphjs/commit/0558e472b7697304c62cb6fe69cc3005e8e1a457)]:
  - @langchain/langgraph-sdk@1.9.25

## 1.0.25

### Patch Changes

- [#2557](https://github.com/langchain-ai/langgraphjs/pull/2557) [`b1e856d`](https://github.com/langchain-ai/langgraphjs/commit/b1e856d987ac16148dc0872d1fecf70e659ef28e) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(sdk): apply state update and goto alongside interrupt resume

  `respond(decision, { update, goto })` now maps to LangGraph's
  `Command(resume, update, goto)`, so a human-in-the-loop UI can commit a state
  update (e.g. push the interrupt card into state) in the **same superstep** as
  the resume — one checkpoint, no separate `updateState` write, no flicker.
  `@langchain/langgraph-api` forwards `update`/`goto` through `input.respond`,
  and `@langchain/core` message instances in `update` are serialized to dicts
  before transport, exactly like `submit()`. Bumps `@langchain/protocol` to
  `^0.0.18` for the `Goto` type.

  `respond`/`respondAll` also apply `update` **optimistically** (mirroring
  `submit()`): the pushed messages paint immediately, with stable ids minted so
  the resumed run's echo reconciles them in place. Without this the interrupt is
  cleared the instant `respond()` dispatches while the pushed card only reappears
  a server round-trip later — so the card would flicker in that gap. The
  optimistic state settles on the resumed run's terminal (pending → sent, or
  rolled back on a failure before any echo).

  User-initiated optimistic writes (`submit()` / `respond()` / `respondAll()`) now
  commit to the store **synchronously**, in the same tick as the triggering event,
  instead of being coalesced onto the next macrotask. This lets a framework render
  the pushed message in the **same commit** as any local UI state the caller flips
  alongside it (e.g. a HITL form swapping its inputs for the resolved card), so the
  card no longer blinks out for the one-macrotask window before the flush lands.
  High-frequency streaming writes keep their macrotask coalescing.

- Updated dependencies [[`b1e856d`](https://github.com/langchain-ai/langgraphjs/commit/b1e856d987ac16148dc0872d1fecf70e659ef28e)]:
  - @langchain/langgraph-sdk@1.9.24

## 1.0.24

### Patch Changes

- Updated dependencies [[`2134c8a`](https://github.com/langchain-ai/langgraphjs/commit/2134c8a2c0bc8dd2ebea33e1191c8dd0c4b83236)]:
  - @langchain/langgraph-sdk@1.9.23

## 1.0.23

### Patch Changes

- Updated dependencies [[`ba31f04`](https://github.com/langchain-ai/langgraphjs/commit/ba31f045d1d458a456c6f6441e8ee81d32c5c700), [`e7e8035`](https://github.com/langchain-ai/langgraphjs/commit/e7e8035fadca5f0d4cbc55bbbb77e65878ab2952), [`9e114e5`](https://github.com/langchain-ai/langgraphjs/commit/9e114e55d362a874878a817740de42fd62ae9db7)]:
  - @langchain/langgraph-sdk@1.9.22

## 1.0.22

### Patch Changes

- [#2522](https://github.com/langchain-ai/langgraphjs/pull/2522) [`3855985`](https://github.com/langchain-ai/langgraphjs/commit/3855985dd049739f145295d236ce6aa02ae2fb0e) Thanks [@christian-bromann](https://github.com/christian-bromann)! - feat(stream): add per-event side-effect selector

  Add `useChannelEffect` (React/Svelte/Vue) / `injectChannelEffect` (Angular), a side-effect counterpart to `useChannel` that invokes an `onEvent` callback once per raw protocol event without re-rendering. This is the idiomatic v1 replacement for the old `onLangChainEvent` / `onCustomEvent` callbacks for analytics and logging. Backed by a new framework-agnostic `acquireChannelEffect` helper in `@langchain/langgraph-sdk/stream` that shares a ref-counted subscription with matching `useChannel` consumers.

- Updated dependencies [[`3855985`](https://github.com/langchain-ai/langgraphjs/commit/3855985dd049739f145295d236ce6aa02ae2fb0e), [`7c3e9e9`](https://github.com/langchain-ai/langgraphjs/commit/7c3e9e93f3c7ec1dc654dac8ee8c03562ee8337b), [`17c44a3`](https://github.com/langchain-ai/langgraphjs/commit/17c44a38b7478e2bc4fe908a54c78ef33fb68ba3)]:
  - @langchain/langgraph-sdk@1.9.21

## 1.0.21

### Patch Changes

- [#2515](https://github.com/langchain-ai/langgraphjs/pull/2515) [`49b8c1a`](https://github.com/langchain-ai/langgraphjs/commit/49b8c1a04cf03a77069a955816b0f5af2f68ab41) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix: make AnyStream a true supertype so selector hooks need no cast

  A concrete `useStream<typeof agent>()` handle was not assignable to
  `AnyStream` because generic-computed covariant members (`toolCalls`,
  `values`) don't widen under `any` — `InferToolCalls<any>[]` resolves to
  `AssembledToolCall<…, never>[]`, narrower than a concrete handle. Override
  those members with their widest forms (preserving each framework's
  reactivity wrapper — plain arrays for React/Svelte, `ShallowRef` for Vue,
  `Signal` for Angular) so the message/tool/value selector hooks accept a
  fully-typed stream without an `as AnyStream` cast.

## 1.0.20

### Patch Changes

- [#2508](https://github.com/langchain-ai/langgraphjs/pull/2508) [`41cd05a`](https://github.com/langchain-ai/langgraphjs/commit/41cd05a411ed262443c2bd1048e1b728b7331ac6) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(sdk): hydrate custom HttpAgentServerAdapter via transport getState

  StreamController now prefers adapter getState() before client.threads.getState,
  HttpAgentServerAdapter implements GET /threads/:id/state, and useStream inherits
  apiUrl from the transport so hydration no longer defaults to localhost:8123.

- Updated dependencies [[`41cd05a`](https://github.com/langchain-ai/langgraphjs/commit/41cd05a411ed262443c2bd1048e1b728b7331ac6)]:
  - @langchain/langgraph-sdk@1.9.20

## 1.0.19

### Patch Changes

- Updated dependencies [[`cad31b4`](https://github.com/langchain-ai/langgraphjs/commit/cad31b42f001a87fcdf57c4c084c655c8762b6a5)]:
  - @langchain/langgraph-sdk@1.9.19

## 1.0.18

### Patch Changes

- [#2500](https://github.com/langchain-ai/langgraphjs/pull/2500) [`f67772f`](https://github.com/langchain-ai/langgraphjs/commit/f67772ff3f7ac13d81576d395d7529de4eb4390b) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(sdk): resume useChannel subscriptions across serial runs

  Enable `resumeOnPause` on the channel projection so `useChannel` keeps
  accumulating events across prompts on the same thread. Clarify selector
  docs and JSDoc: `useChannel` for the full event stream, `useExtension`
  for the latest payload.

- Updated dependencies [[`f67772f`](https://github.com/langchain-ai/langgraphjs/commit/f67772ff3f7ac13d81576d395d7529de4eb4390b)]:
  - @langchain/langgraph-sdk@1.9.18

## 1.0.17

### Patch Changes

- [#2494](https://github.com/langchain-ai/langgraphjs/pull/2494) [`0a0e04e`](https://github.com/langchain-ai/langgraphjs/commit/0a0e04e9ff7e82fd08411cc0094e1f94729a1e1e) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(sdk): revive automatic optimistic submit echo

  Echo `submit()` input into `values` / `messages` immediately with client-side
  id minting and id-based reconciliation as the server streams back. Expose
  per-message `optimisticStatus` via message metadata (`pending` → `sent` /
  `failed`), shallow-merge non-message keys with rollback when no `values`
  arrive, and add an `optimistic: false` hook opt-out. Plumb through React,
  Vue, Svelte, and Angular with browser e2e coverage.

- [#2497](https://github.com/langchain-ai/langgraphjs/pull/2497) [`a9aa8d6`](https://github.com/langchain-ai/langgraphjs/commit/a9aa8d6a9b23f5f7d4c56889fa68697b1e076b31) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(sdk): reconcile subagents and subgraphs on thread reconnect

  Seed deep-agent subagent cards from checkpoint messages and subgraph hosts from a single bounded `getHistory` read during `hydrate()`, so parallel fan-out discovery reappears immediately on refresh instead of waiting for SSE replay. Subagent execution namespaces are promoted through the existing guarded discovery state machine (bulk at hydrate, lazily per opened card via the selector layer). The getHistory cost is O(1) in requests regardless of fan-out width.

- Updated dependencies [[`0a0e04e`](https://github.com/langchain-ai/langgraphjs/commit/0a0e04e9ff7e82fd08411cc0094e1f94729a1e1e), [`658a076`](https://github.com/langchain-ai/langgraphjs/commit/658a076d5b50af9f5b96ab99f26ed629da6e182f), [`a9aa8d6`](https://github.com/langchain-ai/langgraphjs/commit/a9aa8d6a9b23f5f7d4c56889fa68697b1e076b31)]:
  - @langchain/langgraph-sdk@1.9.17

## 1.0.16

### Patch Changes

- Updated dependencies [[`244c24e`](https://github.com/langchain-ai/langgraphjs/commit/244c24eaccff4009df7d83e4320e51a4b310b15f)]:
  - @langchain/langgraph-sdk@1.9.16

## 1.0.15

### Patch Changes

- Updated dependencies [[`9861f42`](https://github.com/langchain-ai/langgraphjs/commit/9861f42cc4fa23d9e80ae45a76d511d7618cda07)]:
  - @langchain/langgraph-sdk@1.9.15

## 1.0.14

### Patch Changes

- Updated dependencies [[`ba583b6`](https://github.com/langchain-ai/langgraphjs/commit/ba583b601d284c689bbfc15397686f1aa7481fba)]:
  - @langchain/langgraph-sdk@1.9.14

## 1.0.13

### Patch Changes

- Updated dependencies [[`0bbe66e`](https://github.com/langchain-ai/langgraphjs/commit/0bbe66e31de3abe7526c7810755a40c31bc60e0d)]:
  - @langchain/langgraph-sdk@1.9.13

## 1.0.12

### Patch Changes

- [#2467](https://github.com/langchain-ai/langgraphjs/pull/2467) [`0491534`](https://github.com/langchain-ai/langgraphjs/commit/04915347128e40fc9617647cadba6b472a357d36) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(sdk): route headless tool resumes through respond on v1 stream

  `useStream` was calling `submit(null, { command })` for headless-tool resumes,
  which dispatches `run.start` without delivering the tool result. Add
  `applyHeadlessToolResumeCommand` to route payloads through `respond` /
  `respondAll`, and tighten headless-tool browser tests to assert end-to-end
  resume and graph completion.

- Updated dependencies [[`0491534`](https://github.com/langchain-ai/langgraphjs/commit/04915347128e40fc9617647cadba6b472a357d36)]:
  - @langchain/langgraph-sdk@1.9.12

## 1.0.11

### Patch Changes

- Updated dependencies [[`863b555`](https://github.com/langchain-ai/langgraphjs/commit/863b555346de02c2c0be290e877b7d260a3f8856), [`0125920`](https://github.com/langchain-ai/langgraphjs/commit/0125920a2c4a87dc1d66aaf541ea16146f8cf842)]:
  - @langchain/langgraph-sdk@1.9.11

## 1.0.10

### Patch Changes

- [#2443](https://github.com/langchain-ai/langgraphjs/pull/2443) [`80a8c12`](https://github.com/langchain-ai/langgraphjs/commit/80a8c1200a240fd984edc4deb26a7787d08c7532) Thanks [@christian-bromann](https://github.com/christian-bromann)! - refactor(sdk): drop StreamSubmitOptions.command and simplify forkFrom

  Remove the misleading submit({ command }) surface from protocol-v2
  StreamController; HITL resume is respond() only. Accept forkFrom as a
  plain checkpoint id string and align protocol-v2 servers and docs.

- [#2448](https://github.com/langchain-ai/langgraphjs/pull/2448) [`2c14b12`](https://github.com/langchain-ai/langgraphjs/commit/2c14b12a80c306578563e77595943037c7c4844d) Thanks [@christian-bromann](https://github.com/christian-bromann)! - protocol-v2: add `respondAll()` and run config/metadata on interrupt resume

  The stream controller (and the React/Angular/Svelte/Vue wrappers) gain a
  `respondAll(responsesById, options)` method to resume several interrupts
  pending at the same checkpoint in a single command — required for runs that
  pause on multiple interrupts at once (e.g. parallel tool-authorization
  prompts), which sequential `respond()` calls cannot handle.

  `respond()` now takes an options object (`{ interruptId?, namespace?,
config?, metadata? }`) so a resumed run can carry the same run-level config
  (model, user context, …) and metadata (trigger source, test flags, …) a
  fresh `submit()` would. The protocol-v2 reference servers read the new
  `responses` batch and `config` / `metadata` fields leniently and fold them
  onto the run that services the `input.respond` command.

- Updated dependencies [[`80c2806`](https://github.com/langchain-ai/langgraphjs/commit/80c2806cb2da93745a640664bd0cf603c2361da9), [`80a8c12`](https://github.com/langchain-ai/langgraphjs/commit/80a8c1200a240fd984edc4deb26a7787d08c7532), [`2c14b12`](https://github.com/langchain-ai/langgraphjs/commit/2c14b12a80c306578563e77595943037c7c4844d)]:
  - @langchain/langgraph-sdk@1.9.10

## 1.0.9

### Patch Changes

- Updated dependencies [[`dbbcb63`](https://github.com/langchain-ai/langgraphjs/commit/dbbcb636e742c38e89854a8ae7ef4e1566d44343)]:
  - @langchain/langgraph-sdk@1.9.9

## 1.0.8

### Patch Changes

- [#2438](https://github.com/langchain-ai/langgraphjs/pull/2438) [`29d2bde`](https://github.com/langchain-ai/langgraphjs/commit/29d2bde235bf85e8a5e1dd59a997266ff894484b) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(sdk): cancel runs on stop by default and add disconnect()

  `stream.stop()` now calls `client.runs.cancel` for the active run before disconnecting the client (default `{ cancel: true }`). Join/rejoin UIs can call `stream.disconnect()` or `stop({ cancel: false })` to leave the agent running server-side.

  This fills a missing gap we found when migrating to v1.

- Updated dependencies [[`29d2bde`](https://github.com/langchain-ai/langgraphjs/commit/29d2bde235bf85e8a5e1dd59a997266ff894484b)]:
  - @langchain/langgraph-sdk@1.9.8

## 1.0.7

### Patch Changes

- [#2435](https://github.com/langchain-ai/langgraphjs/pull/2435) [`cfc8d27`](https://github.com/langchain-ai/langgraphjs/commit/cfc8d274e4dc99cb73ebd9abc4f971622105f08e) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(sdk): unwrap Command tool outputs and hide scoped task tools

  Filter wrapper `task` dispatch events from subagent-scoped tool-call
  projections and parse embedded ToolMessage results from LangGraph
  `Command` payloads on `tool-finished`.

- Updated dependencies [[`cfc8d27`](https://github.com/langchain-ai/langgraphjs/commit/cfc8d274e4dc99cb73ebd9abc4f971622105f08e), [`6b188e8`](https://github.com/langchain-ai/langgraphjs/commit/6b188e80ab989fc8396e1926f729d93b786ca671)]:
  - @langchain/langgraph-sdk@1.9.7

## 1.0.6

### Patch Changes

- [#2430](https://github.com/langchain-ai/langgraphjs/pull/2430) [`f99941f`](https://github.com/langchain-ai/langgraphjs/commit/f99941f5fe8671ddcb6a78e93e5e05f4028d4af4) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(sdk): clear subgraph and subagent discovery on thread swap

  Reset discovery stores in `StreamController.#teardownThread()` so starting a
  new thread does not leave stale subgraph cards or subagent entries from the
  previous run.

- Updated dependencies [[`f99941f`](https://github.com/langchain-ai/langgraphjs/commit/f99941f5fe8671ddcb6a78e93e5e05f4028d4af4)]:
  - @langchain/langgraph-sdk@1.9.6

## 1.0.5

### Patch Changes

- [#2421](https://github.com/langchain-ai/langgraphjs/pull/2421) [`3529e38`](https://github.com/langchain-ai/langgraphjs/commit/3529e3831a488134e7dfaefa4ed7fb1140cf8bb6) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(stream): align AssembledToolCall typing with pre-v1 expectations

  Make `InferToolCalls` resolve to generic `AssembledToolCall` unions, expose
  sync `status`/`error` for reactive bindings, and align type tests across
  React, Vue, Svelte, and Angular SDK packages.

- Updated dependencies [[`3529e38`](https://github.com/langchain-ai/langgraphjs/commit/3529e3831a488134e7dfaefa4ed7fb1140cf8bb6)]:
  - @langchain/langgraph-sdk@1.9.5

## 1.0.4

### Patch Changes

- Updated dependencies [[`9d3c9dd`](https://github.com/langchain-ai/langgraphjs/commit/9d3c9dd3182059f9eca9fd9b14d8f7466b4338c4)]:
  - @langchain/langgraph-sdk@1.9.4

## 1.0.3

### Patch Changes

- Updated dependencies [[`44746b1`](https://github.com/langchain-ai/langgraphjs/commit/44746b1a3b5b49737542b120b9e45d6f94181113), [`4cc6491`](https://github.com/langchain-ai/langgraphjs/commit/4cc6491844f21ed0fc737eaef8498133daa877f7), [`ae8af2d`](https://github.com/langchain-ai/langgraphjs/commit/ae8af2d75aef9a7bbd930d221d1ce03e7fbb90ad), [`01dd046`](https://github.com/langchain-ai/langgraphjs/commit/01dd0462ed300dee5a9a51f229e6c401315f070c), [`2ad1aa4`](https://github.com/langchain-ai/langgraphjs/commit/2ad1aa48c6a3f45340b4833e6de555fdc7348d15), [`75e651b`](https://github.com/langchain-ai/langgraphjs/commit/75e651b9cff1a1e39ad6513b8a5e9b565b9ad7fe), [`f1d651a`](https://github.com/langchain-ai/langgraphjs/commit/f1d651ae14ca178f4a915ac853ba9b439cd55ba3)]:
  - @langchain/langgraph-sdk@1.9.3

## 1.0.3-rc.0

### Patch Changes

- Updated dependencies [[`44746b1`](https://github.com/langchain-ai/langgraphjs/commit/44746b1a3b5b49737542b120b9e45d6f94181113), [`4cc6491`](https://github.com/langchain-ai/langgraphjs/commit/4cc6491844f21ed0fc737eaef8498133daa877f7), [`ae8af2d`](https://github.com/langchain-ai/langgraphjs/commit/ae8af2d75aef9a7bbd930d221d1ce03e7fbb90ad), [`2ad1aa4`](https://github.com/langchain-ai/langgraphjs/commit/2ad1aa48c6a3f45340b4833e6de555fdc7348d15), [`75e651b`](https://github.com/langchain-ai/langgraphjs/commit/75e651b9cff1a1e39ad6513b8a5e9b565b9ad7fe), [`f1d651a`](https://github.com/langchain-ai/langgraphjs/commit/f1d651ae14ca178f4a915ac853ba9b439cd55ba3)]:
  - @langchain/langgraph-sdk@1.9.3-rc.0

## 1.0.2

### Patch Changes

- Updated dependencies [[`4c6875c`](https://github.com/langchain-ai/langgraphjs/commit/4c6875c1e3dd32857d526925865c389e4e9c10c2), [`a5089cd`](https://github.com/langchain-ai/langgraphjs/commit/a5089cda1d9db1e4b50c17cdd12a770a67279905)]:
  - @langchain/langgraph-sdk@1.9.2

## 1.0.1

### Patch Changes

- Updated dependencies [[`2bb66bf`](https://github.com/langchain-ai/langgraphjs/commit/2bb66bf816a8b18b2968ed885ef2df15f684cb4e)]:
  - @langchain/langgraph-sdk@1.9.1

## 1.0.0

### Major Changes

- [#2314](https://github.com/langchain-ai/langgraphjs/pull/2314) [`085a07f`](https://github.com/langchain-ai/langgraphjs/commit/085a07f569b6d7d79728eb7eb6eb3a0c67fcdefb) Thanks [@christian-bromann](https://github.com/christian-bromann)! - Add the React event streaming integration.

  React applications can now use the shared event streaming runtime through
  `useStream`, `useProjection`, `useSuspenseStream`, `StreamProvider`, and
  focused selector hooks for messages, values, tool calls, custom channels,
  extensions, media, message metadata, and submission queues. The new integration
  supports thread-scoped runs, reattachment, interrupts, WebSocket and
  SSE/custom transports, headless tools, subgraphs, subagents, typed stream
  extensions, and strongly typed state/tool-call inference.

  This release also adds media helpers for streaming UI experiences, including
  `useMediaURL`, `useAudioPlayer`, and `useVideoPlayer`, plus selectors for
  audio, images, video, and files. Shared transport, media, protocol event,
  message metadata, and discovery types are exported from the package so React
  components can compose richer streaming interfaces without deep imports.

  The package documentation and tests have been expanded around custom
  transports, selectors, interrupts, multimodal streaming, suspense, submission
  queues, headless tools, subagents, type safety, and migration from the previous
  streaming API.

### Patch Changes

- Updated dependencies [[`085a07f`](https://github.com/langchain-ai/langgraphjs/commit/085a07f569b6d7d79728eb7eb6eb3a0c67fcdefb), [`d1e2fda`](https://github.com/langchain-ai/langgraphjs/commit/d1e2fda1b1165e122362780a62ab8d2ebff9f9b9)]:
  - @langchain/langgraph-sdk@1.9.0

## 0.3.5

### Patch Changes

- [#2354](https://github.com/langchain-ai/langgraphjs/pull/2354) [`733d28e`](https://github.com/langchain-ai/langgraphjs/commit/733d28ea637135876375fa005a8d8a5605a692e6) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(sdk): pin framework SDKs to langgraph-sdk version

## 0.3.4

### Patch Changes

- [#2340](https://github.com/langchain-ai/langgraphjs/pull/2340) [`6bab458`](https://github.com/langchain-ai/langgraphjs/commit/6bab458d4a03ce2d7b2708488b92226899eb94d4) Thanks [@cwlbraa](https://github.com/cwlbraa)! - Respect `fetchStateHistory` when restoring subagent history.

- Updated dependencies [[`6bab458`](https://github.com/langchain-ai/langgraphjs/commit/6bab458d4a03ce2d7b2708488b92226899eb94d4)]:
  - @langchain/langgraph-sdk@1.8.10

## 0.3.3

### Patch Changes

- [#2292](https://github.com/langchain-ai/langgraphjs/pull/2292) [`33293c7`](https://github.com/langchain-ai/langgraphjs/commit/33293c7f3f110bb462d77a2f8671e5b9d0e84b63) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(sdk): buffer subagent messages instead of dropping them

- Updated dependencies [[`33293c7`](https://github.com/langchain-ai/langgraphjs/commit/33293c7f3f110bb462d77a2f8671e5b9d0e84b63)]:
  - @langchain/langgraph-sdk@1.8.8

## 0.3.2

### Patch Changes

- [#2285](https://github.com/langchain-ai/langgraphjs/pull/2285) [`a5dfdb6`](https://github.com/langchain-ai/langgraphjs/commit/a5dfdb61c7af0b957b0064b02cb390a11cd59b56) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(sdk): detect interrupt for Python agents

- Updated dependencies [[`a5dfdb6`](https://github.com/langchain-ai/langgraphjs/commit/a5dfdb61c7af0b957b0064b02cb390a11cd59b56)]:
  - @langchain/langgraph-sdk@1.8.7

## 0.3.1

### Patch Changes

- [`b4a841c`](https://github.com/langchain-ai/langgraphjs/commit/b4a841c4b369db7f0fa93fe1de6b3b1ac3e8d3fb) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(sdk): bump all packages

- Updated dependencies [[`b4a841c`](https://github.com/langchain-ai/langgraphjs/commit/b4a841c4b369db7f0fa93fe1de6b3b1ac3e8d3fb)]:
  - @langchain/langgraph-sdk@1.8.6

## 0.3.0

### Minor Changes

- [#2281](https://github.com/langchain-ai/langgraphjs/pull/2281) [`2b62610`](https://github.com/langchain-ai/langgraphjs/commit/2b626107101bddb13cf662e1583ea1a828c6e0cd) Thanks [@christian-bromann](https://github.com/christian-bromann)! - feat(sdk): support for headless tools

## 0.2.4

### Patch Changes

- [#2279](https://github.com/langchain-ai/langgraphjs/pull/2279) [`3bbb3ff`](https://github.com/langchain-ai/langgraphjs/commit/3bbb3ff65aa3c1de96c7d751c14dc9ee11e3b095) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(sdk): better type inferrence

- Updated dependencies [[`3bbb3ff`](https://github.com/langchain-ai/langgraphjs/commit/3bbb3ff65aa3c1de96c7d751c14dc9ee11e3b095), [`0d04099`](https://github.com/langchain-ai/langgraphjs/commit/0d04099958dcca0a1ed053e6a41cc2c12bab78f5)]:
  - @langchain/langgraph-sdk@1.8.5

## 0.2.3

### Patch Changes

- [#2250](https://github.com/langchain-ai/langgraphjs/pull/2250) [`8eaf410`](https://github.com/langchain-ai/langgraphjs/commit/8eaf41069264753947e5c9633b567e589dc0e532) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(sdk): skip post-stream getHistory for zero-arity onFinish

- Updated dependencies [[`8eaf410`](https://github.com/langchain-ai/langgraphjs/commit/8eaf41069264753947e5c9633b567e589dc0e532)]:
  - @langchain/langgraph-sdk@1.8.2

## 0.2.2

### Patch Changes

- [#2237](https://github.com/langchain-ai/langgraphjs/pull/2237) [`88726df`](https://github.com/langchain-ai/langgraphjs/commit/88726dfe222aed64e5cd5dfa6f77f886b5a0d205) Thanks [@christian-bromann](https://github.com/christian-bromann)! - Extract shared `WithClassMessages<T>` type to `@langchain/langgraph-sdk/ui`

- [#2243](https://github.com/langchain-ai/langgraphjs/pull/2243) [`7dfcbff`](https://github.com/langchain-ai/langgraphjs/commit/7dfcbffd4805b2b4cc41f07f30be57ed732786b4) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(skd): normalize interrupts between JS and Python

- Updated dependencies [[`88726df`](https://github.com/langchain-ai/langgraphjs/commit/88726dfe222aed64e5cd5dfa6f77f886b5a0d205), [`7dfcbff`](https://github.com/langchain-ai/langgraphjs/commit/7dfcbffd4805b2b4cc41f07f30be57ed732786b4)]:
  - @langchain/langgraph-sdk@1.8.1

## 0.2.1

### Patch Changes

- [#2228](https://github.com/langchain-ai/langgraphjs/pull/2228) [`07e9044`](https://github.com/langchain-ai/langgraphjs/commit/07e9044487aeed6f6b40b2b49a52615cda90dcc1) Thanks [@christian-bromann](https://github.com/christian-bromann)! - Fix @langchain/react hook dispatch and Suspense cache ergonomics

- Updated dependencies [[`414a7ad`](https://github.com/langchain-ai/langgraphjs/commit/414a7adf908ba4f7ffef4985df3a95f14202591b)]:
  - @langchain/langgraph-sdk@1.8.0

## 0.2.0

### Minor Changes

- [#2224](https://github.com/langchain-ai/langgraphjs/pull/2224) [`2cb6edd`](https://github.com/langchain-ai/langgraphjs/commit/2cb6edd890d8ac0eb8d99a6e44e1f19b88b9e203) Thanks [@christian-bromann](https://github.com/christian-bromann)! - feat(react): add `useSuspenseStream` hook for React Suspense / Error Boundary integration

- [#2223](https://github.com/langchain-ai/langgraphjs/pull/2223) [`09b9b60`](https://github.com/langchain-ai/langgraphjs/commit/09b9b60fe5acf57d76cda19dbced995bda748204) Thanks [@christian-bromann](https://github.com/christian-bromann)! - feat: add provider/context patterns for React, Vue, Angular, and Svelte SDKs

### Patch Changes

- [`fe4dd5b`](https://github.com/langchain-ai/langgraphjs/commit/fe4dd5b85d285f78b6d499b1f1013927931ea634) Thanks [@christian-bromann](https://github.com/christian-bromann)! - Support `onFinish` callback in custom transport, ensuring it is called when the stream completes.

- [`fe4dd5b`](https://github.com/langchain-ai/langgraphjs/commit/fe4dd5b85d285f78b6d499b1f1013927931ea634) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(sdk): fetch subagent history

- [`fe4dd5b`](https://github.com/langchain-ai/langgraphjs/commit/fe4dd5b85d285f78b6d499b1f1013927931ea634) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(react/vue/svelte/angular): clean up Readme and dev deps

- [`fe4dd5b`](https://github.com/langchain-ai/langgraphjs/commit/fe4dd5b85d285f78b6d499b1f1013927931ea634) Thanks [@christian-bromann](https://github.com/christian-bromann)! - Forward streamSubgraphs in custom transports

- Updated dependencies [[`fe4dd5b`](https://github.com/langchain-ai/langgraphjs/commit/fe4dd5b85d285f78b6d499b1f1013927931ea634), [`fe4dd5b`](https://github.com/langchain-ai/langgraphjs/commit/fe4dd5b85d285f78b6d499b1f1013927931ea634), [`fe4dd5b`](https://github.com/langchain-ai/langgraphjs/commit/fe4dd5b85d285f78b6d499b1f1013927931ea634)]:
  - @langchain/langgraph-sdk@1.7.5

## 0.1.3

### Patch Changes

- [#2014](https://github.com/langchain-ai/langgraphjs/pull/2014) [`745112c`](https://github.com/langchain-ai/langgraphjs/commit/745112c0d754d0403aab415f46550dd61474dbd9) Thanks [@TheComputerM](https://github.com/TheComputerM)! - fix: use optimistic threadId in a custom stream

- [#2165](https://github.com/langchain-ai/langgraphjs/pull/2165) [`8faf05c`](https://github.com/langchain-ai/langgraphjs/commit/8faf05c939051effda4d3566d2f24a0a96ae7a56) Thanks [@christian-bromann](https://github.com/christian-bromann)! - feat(sdk): convert history messages to BaseMessage instances in framework SDKs

  When accessing `stream.history` in the framework SDK packages (React,
  Svelte, Angular, Vue), messages within thread state values are now
  converted to proper @langchain/core BaseMessage class instances (e.g.
  HumanMessage, AIMessage) instead of being returned as plain objects.

  The base `@langchain/langgraph-sdk` package is intentionally unchanged
  and continues to return plain Message dicts for backward compatibility.

  - Add `ensureHistoryMessageInstances` utility to convert messages within
    ThreadState values to BaseMessage instances
  - Add `HistoryWithBaseMessages` type utility so `state.values.messages`
    is typed as `BaseMessage[]` in framework SDK history
  - Update `WithClassMessages` in all four framework SDKs to remap the
    `history` property type accordingly
  - Add unit tests (messages.test.ts) and type tests (stream-types.test-d.ts)
    in the base SDK verifying plain Message behavior is preserved
  - Add integration tests and type tests in all four framework SDKs
    verifying BaseMessage conversion

- Updated dependencies [[`745112c`](https://github.com/langchain-ai/langgraphjs/commit/745112c0d754d0403aab415f46550dd61474dbd9), [`8faf05c`](https://github.com/langchain-ai/langgraphjs/commit/8faf05c939051effda4d3566d2f24a0a96ae7a56)]:
  - @langchain/langgraph-sdk@1.7.1

## 0.1.2

### Patch Changes

- [#2162](https://github.com/langchain-ai/langgraphjs/pull/2162) [`b518c47`](https://github.com/langchain-ai/langgraphjs/commit/b518c474f659538a62f4960b73b39c6d69f58807) Thanks [@christian-bromann](https://github.com/christian-bromann)! - update deps

## 0.1.1

### Patch Changes

- [`9c2bc9e`](https://github.com/langchain-ai/langgraphjs/commit/9c2bc9ef32abe5b33c8e67e7c8c7b3da7de5e0b0) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(react): bump version

## 0.1.0

### Minor Changes

- [#2001](https://github.com/langchain-ai/langgraphjs/pull/2001) [`e051ef6`](https://github.com/langchain-ai/langgraphjs/commit/e051ef6aa8301f39badc9f496cbacef73bb4e2c4) Thanks [@christian-bromann](https://github.com/christian-bromann)! - feat(react): initial first release for `@langchain/react`

### Patch Changes

- Updated dependencies [[`e051ef6`](https://github.com/langchain-ai/langgraphjs/commit/e051ef6aa8301f39badc9f496cbacef73bb4e2c4)]:
  - @langchain/langgraph-sdk@1.7.0
