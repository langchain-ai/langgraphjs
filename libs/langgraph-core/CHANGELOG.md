# @langchain/langgraph

## 1.8.2

### Patch Changes

- [#3624](https://github.com/langchain-ai/langgraphjs/pull/3624) [`9ff353a`](https://github.com/langchain-ai/langgraphjs/commit/9ff353a70d87221e06647253495a50aeeac32f89) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - fix(langgraph): stop `addConditionalEdges` from writing to `Object.prototype` when the source node name is an inherited key such as `__proto__`, and reject edges and interrupts that name inherited keys at compile time

- [#3610](https://github.com/langchain-ai/langgraphjs/pull/3610) [`eeecff3`](https://github.com/langchain-ai/langgraphjs/commit/eeecff32682fe99f9dbeecce4aae7fcb940f8db8) Thanks [@richardscarrott](https://github.com/richardscarrott)! - `ToolNode` adds the tool call's id to the config metadata it runs each tool with, as `lc_tool_call_id`

## 1.8.1

### Patch Changes

- [#3584](https://github.com/langchain-ai/langgraphjs/pull/3584) [`d10f8a7`](https://github.com/langchain-ai/langgraphjs/commit/d10f8a78ef3e711e57841a0ab2847f5e2ddc6840) Thanks [@eliornl](https://github.com/eliornl)! - `RemoteGraph.streamEvents({ version: "v3" })` marks its `client.threads.stream()` calls, so the SDK's deprecation warning for that method, which would send its users to a call they never made, doesn't fire for them.
- Updated dependencies [[`fee65d6`](https://github.com/langchain-ai/langgraphjs/commit/fee65d647ff5c03355413a63dbc201a10bca9c8d), [`d10f8a7`](https://github.com/langchain-ai/langgraphjs/commit/d10f8a78ef3e711e57841a0ab2847f5e2ddc6840)]:
  - @langchain/langgraph-sdk@1.18.2

## 1.8.0

### Minor Changes

- [#3582](https://github.com/langchain-ai/langgraphjs/pull/3582) [`6e8ee41`](https://github.com/langchain-ai/langgraphjs/commit/6e8ee417cffc9ad38890e9b68d7c8c31fdcd6326) Thanks [@eliornl](https://github.com/eliornl)! - Deprecate event streaming: `streamEvents({ version: "v3" })` and the run object it returns, `RemoteGraph.streamEvents({ version: "v3" })`, stream transformers (`compile({ transformers })` and `withConfig({ streamTransformers })`), the `@langchain/langgraph/stream` entrypoint and the v3 streaming exports. Everything keeps working and carries `@deprecated` JSDoc. The first `streamEvents({ version: "v3" })` call in a process logs a warning, and so does the first `RemoteGraph` v3 call. Passing transformers to `compile()` or `withConfig()` logs nothing. Use `graph.stream()` with `streamMode` instead, and write custom data with `config.writer`. `RemoteGraph` event streaming will be removed in 1.9.0 and in-process event streaming in 2.0. See https://docs.langchain.com/oss/javascript/migrate/event-streaming

### Patch Changes

- Updated dependencies [[`a7fd11b`](https://github.com/langchain-ai/langgraphjs/commit/a7fd11b091b33a6cba8bbfc42a3938dca060053c)]:
  - @langchain/langgraph-sdk@1.18.1

## 1.7.10

### Patch Changes

- Updated dependencies [[`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589), [`e9768e3`](https://github.com/langchain-ai/langgraphjs/commit/e9768e3131cb000b865d86b8de39d6d12b73b589)]:
  - @langchain/langgraph-sdk@1.18.0

## 1.7.9

### Patch Changes

- [#3571](https://github.com/langchain-ai/langgraphjs/pull/3571) [`b7c4f82`](https://github.com/langchain-ai/langgraphjs/commit/b7c4f82fe3ab1a4390ac5ff3f13f91ef19279022) Thanks [@richardscarrott](https://github.com/richardscarrott)! - When one task in a step stops at an interrupt and another drains, the step now ends as the interrupt, whichever finishes first. Before, it could end as drained, and resuming it would skip an `interruptBefore` / `interruptAfter`. A real error in the same step still wins over both, and a drain no longer cancels the step's other tasks.

- [#2963](https://github.com/langchain-ai/langgraphjs/pull/2963) [`82db3e4`](https://github.com/langchain-ai/langgraphjs/commit/82db3e4dce17b37787792ce4454f52a20984c082) Thanks [@zduric-langchain](https://github.com/zduric-langchain)! - streamEvents v3 `run.messages` now only includes AI messages, so human, system and other non-AI messages a node writes to state (such as the summary `HumanMessage` from summarization middleware) no longer show up there. A `ChatMessage` with the `assistant` role is still included. These messages stay on the raw `messages` channel, now labeled with their protocol role (`ai`, `human`, `system` or `tool`) instead of `ai`. `RemoveMessage` and messages with a role outside the protocol are no longer emitted on the `messages` channel.

- [#3571](https://github.com/langchain-ai/langgraphjs/pull/3571) [`b7c4f82`](https://github.com/langchain-ai/langgraphjs/commit/b7c4f82fe3ab1a4390ac5ff3f13f91ef19279022) Thanks [@richardscarrott](https://github.com/richardscarrott)! - A subgraph that doesn't save as it goes (`checkpointer: false`, or `durability: "exit"`) no longer drains. It finishes, and its parent drains at its own boundary, so resuming a drained run never reruns a finished subgraph step.

## 1.7.8

### Patch Changes

- [#3470](https://github.com/langchain-ai/langgraphjs/pull/3470) [`8169e17`](https://github.com/langchain-ai/langgraphjs/commit/8169e17b2b598ff0de7820fefc0ff379c067e49e) Thanks [@KiewanVillatel](https://github.com/KiewanVillatel)! - `GraphInterrupt` (and `NodeInterrupt`) and `ParentCommand` now carry `ls_run_status = "interrupted"`, so tracers report these runs as interrupted instead of errored.

- [#3554](https://github.com/langchain-ai/langgraphjs/pull/3554) [`a61537b`](https://github.com/langchain-ai/langgraphjs/commit/a61537bf46161a89d820eaee22ce1ac19cd5fadd) Thanks [@jackjin1997](https://github.com/jackjin1997)! - fix(langgraph): respect an explicit `signal` passed to a graph invoked inside another graph's node, instead of letting the inherited parent signal replace it. Breaking out of a nested `graph.stream()` inside a node now also stops the child run, as it already does at the top level.

- [#3555](https://github.com/langchain-ai/langgraphjs/pull/3555) [`d50230e`](https://github.com/langchain-ai/langgraphjs/commit/d50230e32c1cd4b4df6839b829739dd5214693c2) Thanks [@eliornl](https://github.com/eliornl)! - With LangSmith tracing on, a graph streamed with `streamMode: "messages"` from inside another graph's node streams its models' tokens again, each once, instead of only each node's returned message.
- Updated dependencies [[`180e295`](https://github.com/langchain-ai/langgraphjs/commit/180e295a1e4a8c4bebd68bd835c0de4318b59643), [`fefb2be`](https://github.com/langchain-ai/langgraphjs/commit/fefb2be59ae81f271e54ad459df15591da97af00), [`97bda4f`](https://github.com/langchain-ai/langgraphjs/commit/97bda4f7523ad8e463d2ea55a1621b99d43e13ed), [`7128305`](https://github.com/langchain-ai/langgraphjs/commit/7128305a8e6af0af3e5596727bda6169d29ff542), [`84ecc9c`](https://github.com/langchain-ai/langgraphjs/commit/84ecc9ca633057d0f913d2ad2565702c259163f8)]:
  - @langchain/langgraph-sdk@1.17.1

## 1.7.7

### Patch Changes

- [#3505](https://github.com/langchain-ai/langgraphjs/pull/3505) [`25af35e`](https://github.com/langchain-ai/langgraphjs/commit/25af35e0f81d48609d33d4fede39811140839f9f) Thanks [@sera-wi](https://github.com/sera-wi)! - A root graph's input messages without an id, or with an empty one, get an id derived from the run's `configurable.run_id`, `uuid5("input:{key}:{index}", runId)`, when it is a UUID. The id matches Python's, and a server can find a run's input messages from the run alone. `inputMessageId(runId, key, index)` is exported. Graphs a node invokes, `Command` input, and runs without a `configurable.run_id` keep random ids; the trace `runId` is not used. A derived id already on the thread (a reused run id) logs a warning and gets a random id.

## 1.7.6

### Patch Changes

- [#3443](https://github.com/langchain-ai/langgraphjs/pull/3443) [`61aad39`](https://github.com/langchain-ai/langgraphjs/commit/61aad39ef67051aa04cacd57b75a60538c5fd72d) Thanks [@sera-wi](https://github.com/sera-wi)! - A message object written to a messages `DeltaChannel` with `id: ""` now gets an id, as plain objects and strings already did. Before, two such messages in one write collapsed into one.

- [#3412](https://github.com/langchain-ai/langgraphjs/pull/3412) [`a35bd0a`](https://github.com/langchain-ai/langgraphjs/commit/a35bd0aaa69e8891224f5b1fa03a99c747dc2954) Thanks [@sera-wi](https://github.com/sera-wi)! - Messages written to a `messagesStateReducer` channel, by a node or as `StateGraph` input, get an id before they are saved, so `updates` events, saved writes and state hold the same id, and a replay, fork or resume keeps it. `StateGraph` input messages in a `DeltaChannel(messagesDeltaReducer)` channel get their ids before the input checkpoint is saved too.

## 1.7.5

### Patch Changes

- [#3295](https://github.com/langchain-ai/langgraphjs/pull/3295) [`5d41764`](https://github.com/langchain-ai/langgraphjs/commit/5d417645e48a615d52d6033c2624e9755690a6e6) Thanks [@eliornl](https://github.com/eliornl)! - With a zod state schema, node updates and run input are validated with the cached partial schema instead of a new zod schema per update, which zod had to compile every time. A 50-step run on a 30-field zod state is 1.65x faster.

- [#3297](https://github.com/langchain-ai/langgraphjs/pull/3297) [`0ccd9a2`](https://github.com/langchain-ai/langgraphjs/commit/0ccd9a237419b5d9fb2d6dfaebb413cbabb0ad31) Thanks [@eliornl](https://github.com/eliornl)! - The Pregel loop finds `DeltaChannel` and `UntrackedValue` channels once per run instead of scanning every channel on each task and step. A 1,000-node chain runs 1.37x faster.

- [#3294](https://github.com/langchain-ai/langgraphjs/pull/3294) [`a770874`](https://github.com/langchain-ai/langgraphjs/commit/a770874c66602625d6258ea4d5275ca912a0796c) Thanks [@eliornl](https://github.com/eliornl)! - `messagesStateReducer` does less work per update on a long history: it rules out message chunks with a native prototype check first, looks up only the ids the update touches, and skips the removal pass when nothing is removed. A call on 2,000 messages is 4x faster.

- [#3296](https://github.com/langchain-ai/langgraphjs/pull/3296) [`0994aa8`](https://github.com/langchain-ai/langgraphjs/commit/0994aa8aeb9c301c97565bf9608cf956fc65f7be) Thanks [@eliornl](https://github.com/eliornl)! - The runner keeps a step's running tasks in a `Map`. Listing them took longer with every task, which made wide `Send` fan-outs quadratic: 500 parallel tasks now run 1.4x faster.

- [#3293](https://github.com/langchain-ai/langgraphjs/pull/3293) [`b382028`](https://github.com/langchain-ai/langgraphjs/commit/b3820280fe63573b16d60da871f515008e509906) Thanks [@eliornl](https://github.com/eliornl)! - LangGraph's own writers and branch runners inside each node no longer enter an async context. Entering one made `@langchain/core` build a LangSmith run tree on every call, even with tracing off, so graphs whose nodes do little work run up to 1.75x faster. Node functions, edge functions and tools keep their context.
- Updated dependencies [[`a4a8cb4`](https://github.com/langchain-ai/langgraphjs/commit/a4a8cb4db09d0acfc286b16dbb803f1240739924), [`74c6edd`](https://github.com/langchain-ai/langgraphjs/commit/74c6edd9768e0312425af544fd505a543a0a0370), [`62e40b9`](https://github.com/langchain-ai/langgraphjs/commit/62e40b998f769ccf9d872d394d2fd3d6796a0ddf), [`cfa7a37`](https://github.com/langchain-ai/langgraphjs/commit/cfa7a373229d6d215395ccdfcb52dfadc28fb12e), [`feb9832`](https://github.com/langchain-ai/langgraphjs/commit/feb9832ee5c1438f5f403afa9e00b0d9ce6b934f), [`fd10c3a`](https://github.com/langchain-ai/langgraphjs/commit/fd10c3a2c7c1b4d4e6d4339c32a546b44385af89), [`6033cc7`](https://github.com/langchain-ai/langgraphjs/commit/6033cc746bebf962cb0120e06499a838a512bac3), [`abea7e8`](https://github.com/langchain-ai/langgraphjs/commit/abea7e8b42d1a9a38bb5a07c66228798e068f1d5), [`a9dc990`](https://github.com/langchain-ai/langgraphjs/commit/a9dc9907bad977259687dfa467d0e0fd6809d10f), [`6d8d5fd`](https://github.com/langchain-ai/langgraphjs/commit/6d8d5fd0dcb53e385b48a5e6a0bc044722fea68f), [`4cef0cc`](https://github.com/langchain-ai/langgraphjs/commit/4cef0cca4315150b8c49757d3b82533eb138b6c8), [`7eb96bc`](https://github.com/langchain-ai/langgraphjs/commit/7eb96bceed9f0814921101110dc2c594bb816e66), [`6aa450d`](https://github.com/langchain-ai/langgraphjs/commit/6aa450d3e3a0ec277390be20c1d3f33cdb09ce96), [`09e4351`](https://github.com/langchain-ai/langgraphjs/commit/09e4351a78bed1487c245d0bf5a9b0693937151d), [`b2bc8eb`](https://github.com/langchain-ai/langgraphjs/commit/b2bc8eb322c869825e82d68186caf1c9424e8fc2), [`82a7d07`](https://github.com/langchain-ai/langgraphjs/commit/82a7d070eff81a653d2b292ef5e2ad8169e91555), [`dd0c346`](https://github.com/langchain-ai/langgraphjs/commit/dd0c346df9f77446f0fd61491fa1a45970ae1cdf), [`6cf515f`](https://github.com/langchain-ai/langgraphjs/commit/6cf515ff63a29a90e8c3220b36c2727f1b0db856), [`99b9dde`](https://github.com/langchain-ai/langgraphjs/commit/99b9dde5a75cbbd3a2fa72c2014f38fbad053d1b), [`e337917`](https://github.com/langchain-ai/langgraphjs/commit/e3379170d2bdea6b603949e83475f01024e7c3c3), [`77bf3db`](https://github.com/langchain-ai/langgraphjs/commit/77bf3db1b81e7f30d341e4e8bc56d264e41cb341)]:
  - @langchain/langgraph-checkpoint@1.2.3
  - @langchain/langgraph-sdk@1.17.0

## 1.7.4

### Patch Changes

- Updated dependencies [[`c3c2c56`](https://github.com/langchain-ai/langgraphjs/commit/c3c2c56b6b1eaaa2f2338cded1f2ff501169e646), [`7c28214`](https://github.com/langchain-ai/langgraphjs/commit/7c28214376f5bc7bb88903130e066f08dec7ea21), [`f9bad09`](https://github.com/langchain-ai/langgraphjs/commit/f9bad0936380e2cabb9614ad3220bfe6f01ea98e), [`3f15c7c`](https://github.com/langchain-ai/langgraphjs/commit/3f15c7cddf8832c841cdbd0db74f7218f747f1cf), [`c354854`](https://github.com/langchain-ai/langgraphjs/commit/c354854a9afd835837dad53d8443be944e9c400a), [`13c9590`](https://github.com/langchain-ai/langgraphjs/commit/13c9590a75bad3d0f653b22ec8dca5c344014d8d), [`bd2c46c`](https://github.com/langchain-ai/langgraphjs/commit/bd2c46c3a8167f1e71357ca59a26f9944d49ed44), [`6aec378`](https://github.com/langchain-ai/langgraphjs/commit/6aec378fdc74450f225482f61d865ad0951ce082), [`bbbc710`](https://github.com/langchain-ai/langgraphjs/commit/bbbc710910925151c9764e0041b5ef16490073b1), [`1adb1ec`](https://github.com/langchain-ai/langgraphjs/commit/1adb1ec6f6ae9ec7e4a7e66131309007211c2992), [`737e53b`](https://github.com/langchain-ai/langgraphjs/commit/737e53b1d8f613e8844764b0f2f7c012e548a15c), [`eb174a8`](https://github.com/langchain-ai/langgraphjs/commit/eb174a85b006c3b71626c9fb1edd2b4fdbd2cbbe), [`679a50f`](https://github.com/langchain-ai/langgraphjs/commit/679a50ff435cd1deb8482415c60d3a86e1e66f3a), [`75297cb`](https://github.com/langchain-ai/langgraphjs/commit/75297cbffc1eeb95ec183d82decf7c3f324cc54d), [`e2e196e`](https://github.com/langchain-ai/langgraphjs/commit/e2e196e9122bd56abfa2279c93763453da6e8b76), [`d685e95`](https://github.com/langchain-ai/langgraphjs/commit/d685e95fbd025de69d7a51bce5b45e7ead724b61), [`c8a9c7d`](https://github.com/langchain-ai/langgraphjs/commit/c8a9c7de5f2c57362094815ab3024e133834ee91)]:
  - @langchain/langgraph-sdk@1.16.0

## 1.7.3

### Patch Changes

- [#3308](https://github.com/langchain-ai/langgraphjs/pull/3308) [`c6874b4`](https://github.com/langchain-ai/langgraphjs/commit/c6874b4095a5c3d2d12512cb90999d9e4f36eeb0) Thanks [@richardscarrott](https://github.com/richardscarrott)! - match whole namespace segments in `getSubgraphs` and `getSubgraphsAsync`, so a `namespace` such as `research_review` no longer also yields `research|review`, and yield a namespace's subgraph once when a node declares several `subgraphs`

- [#3090](https://github.com/langchain-ai/langgraphjs/pull/3090) [`3944b75`](https://github.com/langchain-ai/langgraphjs/commit/3944b75c9344ce5703c12d8144c6b9168057da59) Thanks [@OsamaAnsar](https://github.com/OsamaAnsar)! - Stop the run when a consumer breaks out of a `for await` loop over `graph.stream()` or `graph.streamEvents()`, or cancels the stream's reader. Only an explicit `stream.cancel()` aborted the run before; breaking out of the loop left the remaining nodes running in the background.

## 1.7.2

### Patch Changes

- [#3258](https://github.com/langchain-ai/langgraphjs/pull/3258) [`585b78b`](https://github.com/langchain-ai/langgraphjs/commit/585b78bbc8249014c6d092ff0e38699679b33034) Thanks [@richardscarrott](https://github.com/richardscarrott)! - `getState` and `getStateHistory` report the `result` of a task that was interrupted and then resumed. The task's interrupt write stays on the checkpoint after it finishes, and that hid the result, so a node with human-in-the-loop never showed what it returned in history. A task that failed after writing some output now reports that output as its `result` too, as in Python. A task still paused at an interrupt keeps `result: undefined`.
- Updated dependencies [[`0398106`](https://github.com/langchain-ai/langgraphjs/commit/03981062e9010b7454b8e9e290455d9d96306db9), [`5e70fcf`](https://github.com/langchain-ai/langgraphjs/commit/5e70fcf1dcde1d173513139ee3e3eece14d57a95), [`e76a53e`](https://github.com/langchain-ai/langgraphjs/commit/e76a53e7a2c659ff3f63bc26ebb054338968e2ba), [`dcbe966`](https://github.com/langchain-ai/langgraphjs/commit/dcbe966ed9a8487806d3ce6afd93b986611499b5), [`dcbe966`](https://github.com/langchain-ai/langgraphjs/commit/dcbe966ed9a8487806d3ce6afd93b986611499b5)]:
  - @langchain/langgraph-sdk@1.15.0

## 1.7.1

### Patch Changes

- [#3241](https://github.com/langchain-ai/langgraphjs/pull/3241) [`49f86a7`](https://github.com/langchain-ai/langgraphjs/commit/49f86a7a3baa401281de836e5fa713185655e9b3) Thanks [@eliornl](https://github.com/eliornl)! - feat(langgraph): add `isUnknownInterruptError`, which matches the error by name like `isGraphInterrupt`, so it also recognizes an `UnknownInterruptError` thrown by another copy of `@langchain/langgraph`

- [#3247](https://github.com/langchain-ai/langgraphjs/pull/3247) [`95ce066`](https://github.com/langchain-ai/langgraphjs/commit/95ce066af5a71c7ad114ccc538fd02dae300561a) Thanks [@eliornl](https://github.com/eliornl)! - chore: depend on @langchain/protocol 0.0.21, which types `input.answered`, and map `input.answered` to the `input` channel in `inferChannel`. `input` subscribers now get `input.answered` as well as `input.requested`, so code that reads `data.interrupt_id` should check `event.method` first.

- [#3218](https://github.com/langchain-ai/langgraphjs/pull/3218) [`ad73c37`](https://github.com/langchain-ai/langgraphjs/commit/ad73c37142bc5f7bec3b78819edd7ab72874c13e) Thanks [@eliornl](https://github.com/eliornl)! - Task results in the `tasks` and `debug` stream modes carry the task's `error` (`null` when it succeeded), as they do in Python, so a failed task no longer looks completed.

- [#3226](https://github.com/langchain-ai/langgraphjs/pull/3226) [`429accb`](https://github.com/langchain-ai/langgraphjs/commit/429accb738ab24d7b96f281d8ee0861f5e98e571) Thanks [@eliornl](https://github.com/eliornl)! - docs(langgraph): `UnknownInterruptError` says each `interrupt()` call in a task has its own id
- Updated dependencies [[`c7861c1`](https://github.com/langchain-ai/langgraphjs/commit/c7861c127acf981a01b1745690018f942e1226ba), [`95ce066`](https://github.com/langchain-ai/langgraphjs/commit/95ce066af5a71c7ad114ccc538fd02dae300561a), [`fe93dbe`](https://github.com/langchain-ai/langgraphjs/commit/fe93dbed0ea371a0a9b6c7fdf33fa458ff1900fa), [`ebf99fe`](https://github.com/langchain-ai/langgraphjs/commit/ebf99fe6a403cb119d36d117cfc82b9111c8111b), [`5d1ceb0`](https://github.com/langchain-ai/langgraphjs/commit/5d1ceb0016cf8a5304c75554c99d3d79f81470ac), [`fe93dbe`](https://github.com/langchain-ai/langgraphjs/commit/fe93dbed0ea371a0a9b6c7fdf33fa458ff1900fa)]:
  - @langchain/langgraph-sdk@1.14.0

## 1.7.0

### Minor Changes

- [#3221](https://github.com/langchain-ai/langgraphjs/pull/3221) [`ed01e50`](https://github.com/langchain-ai/langgraphjs/commit/ed01e50ca29b3d20cc45c30a1630f231fba25dd7) Thanks [@eliornl](https://github.com/eliornl)! - feat(langgraph): give each interrupt() in a task its own id
  
  An interrupt raised after its task already got answers now gets its own id: the namespace hash plus the answer count. A task's first question keeps its id, and strict resume refuses an answer retried after a node asked its next question. Ids saved by older versions still answer: when a resume map has no entry for the task's next interrupt, the first id is used. A node retried by its retry policy now reuses its task's answers instead of asking again.

- [#3211](https://github.com/langchain-ai/langgraphjs/pull/3211) [`73df3cb`](https://github.com/langchain-ai/langgraphjs/commit/73df3cb6f7fac8af2a10b5f1b2b5e1cdcd7c0fa7) Thanks [@eliornl](https://github.com/eliornl)! - feat(langgraph): add a strict resume mode that refuses stale interrupt answers
  
  With the private configurable key `__pregel_strict_resume` set, the root graph throws `UnknownInterruptError` before writing anything when a `Command({ resume })` names an interrupt that isn't pending, is an empty map, or is one value while several interrupts are pending. The error's `reason` (`not_pending`, `empty_map` or `ambiguous`) says which, with the interrupt ids involved in `interruptIds` and `pendingIds`. Without the key, resuming behaves as before.
  
  A task that raises several interrupts at once, such as a subgraph with parallel interrupts, now keeps all of them; before, only the last one was saved. `Command({ resume: false })` and other falsy resume values now reach `interrupt()` instead of throwing `EmptyInputError`.

### Patch Changes

- Updated dependencies [[`caa5c53`](https://github.com/langchain-ai/langgraphjs/commit/caa5c53a65b0d0cce2a597167087f1bf9b170437), [`75deb9a`](https://github.com/langchain-ai/langgraphjs/commit/75deb9a65b7e3254429ec193db35953b69ad605c), [`5ef8ba8`](https://github.com/langchain-ai/langgraphjs/commit/5ef8ba8cad1b3638d9f0bba2f2db58db7dcfaa33), [`08f6d06`](https://github.com/langchain-ai/langgraphjs/commit/08f6d069af8a51f913a63990bec31f0fe985b5f7), [`d955450`](https://github.com/langchain-ai/langgraphjs/commit/d9554503a7ccef99f46474831ec93ed1c527ca57), [`2f42fb1`](https://github.com/langchain-ai/langgraphjs/commit/2f42fb196d840931f11a4da114f030f3ba4a90fe), [`7209193`](https://github.com/langchain-ai/langgraphjs/commit/7209193a2b7f5f9275780953d92ebc454c8550d4)]:
  - @langchain/langgraph-sdk@1.13.0

## 1.6.1

### Patch Changes

- [#3058](https://github.com/langchain-ai/langgraphjs/pull/3058) [`f64d595`](https://github.com/langchain-ai/langgraphjs/commit/f64d5954b721ee53746f03bf456680743b471d15) Thanks [@hntrl](https://github.com/hntrl)! - Restore per-node `tracePolicy`, using `@langchain/core`'s `TracePolicy` (requires `@langchain/core` >= 1.3.4). It only changes what `LangChainTracer` sends to LangSmith; execution, streaming, and other callbacks see raw values.
- Updated dependencies [[`2f7b082`](https://github.com/langchain-ai/langgraphjs/commit/2f7b082df1fdf18122e41dead7cce7cda3c7fb6a), [`60bf21d`](https://github.com/langchain-ai/langgraphjs/commit/60bf21d7ab897a94d652a0258df6896b3ed0bfdb)]:
  - @langchain/langgraph-sdk@1.12.10

## 1.6.0

### Minor Changes

- [#3121](https://github.com/langchain-ai/langgraphjs/pull/3121) [`dbfb9a5`](https://github.com/langchain-ai/langgraphjs/commit/dbfb9a5e93000b6a0e2ee27d428866a6ea006d36) Thanks [@eliornl](https://github.com/eliornl)! - fix(langgraph): give messages and tools events the namespace of the graph that ran them
  
  `messages` and `tools` stream events now carry the namespace of the graph that ran them:
  
  - An event's namespace no longer ends with the node that made the call. Root tokens have the namespace `[]`, so with `subgraphs: true` they stream as `messages`, not `messages|model:<id>`, and a subgraph's tokens as `messages|sub:<id>`.
  - Events from a model or tool called inside a `task()` belong to the graph that called the task: they stream without `subgraphs: true`, under that graph's namespace.
  - Without `subgraphs: true`, events from inside subgraphs no longer stream. A subgraph node's returned messages still stream, whole, when it ends, and a node that streams its own subgraph with `streamMode: "messages"` or `"tools"` still receives that subgraph's events.
  - Messages sent with `pushMessage` follow the same rules, so a node that streams its own subgraph receives the messages that subgraph pushes.
  - Apps that show subagent messages as they stream, like `useStream` with `filterSubagentMessages`, now need `streamSubgraphs: true` when they submit, as they already did with a Python server.
  
  `streamEvents` with `version: "v3"` is unchanged.

### Patch Changes

- [#3119](https://github.com/langchain-ai/langgraphjs/pull/3119) [`58d490e`](https://github.com/langchain-ai/langgraphjs/commit/58d490e07568621787a814ab7ce24e5da0cfe658) Thanks [@eliornl](https://github.com/eliornl)! - fix(langgraph): keep every message a node returns in messages stream mode
  
  - In `streamMode: "messages"`, the id-less messages a node returned all got one id, and an id-less message could take the id of a sibling that had one, so the messages reducer kept only one of them and the saved state depended on the stream mode. Each id-less message of a node's output now gets its own id.
  - Messages a node returns through `Command({ update })` are now emitted in `messages` mode, as in Python. So are all the messages of a list of updates that holds a `Command`, such as `ToolNode` returns when one of its tools returns a `Command`; before, none of that list's messages were emitted, and they reached clients only with the next `values` event.
  - A model tagged `nostream` still streams no tokens, but when its node returns its message in a list with a `Command`, as `createAgent` does, that message now streams whole when the node ends, as it already did for a plain update and does in Python.
  
  `streamEvents` with `version: "v3"` is unchanged.

- [#3145](https://github.com/langchain-ai/langgraphjs/pull/3145) [`5cf585b`](https://github.com/langchain-ai/langgraphjs/commit/5cf585bae6ed80488e59ff752f04390be3b9e6a8) Thanks [@hntrl](https://github.com/hntrl)! - fix(langgraph): route a RemoteGraph's subgraph events like a local graph's when it streams inside a node
  
  When a node streams a `RemoteGraph` and its parent graph is streamed with `subgraphs: true`:
  
  - The node no longer receives the remote graph's subgraph events unless it passed `subgraphs: true` itself. With `streamMode: "updates"` it got `["model", "child"]` where a local graph gives `["child"]`. `messages` events are not filtered. The server sends each message once, from the namespace where it first saw it, so it never sends the top-level copy the node would get from a local graph, and filtering would leave the node with no messages.
  - The parent now receives the remote graph's subgraph events, at every depth. Before, it received only the remote graph's top-level events.
  - The same holds when the node passes `subgraphs: false`. Before, that turned off subgraph events for the parent too. So a node that streams with `streamMode: "messages"` and `subgraphs: false` now gets the subgraph's message tokens instead of the whole message at the top level, as it already did when it didn't pass `subgraphs`, and as Python's `RemoteGraph` does.

- [#3127](https://github.com/langchain-ai/langgraphjs/pull/3127) [`a3fe525`](https://github.com/langchain-ai/langgraphjs/commit/a3fe52505c82953c9636330ab2d1266d382366ec) Thanks [@sera-wi](https://github.com/sera-wi)! - List a `ToolNode`'s tool names under the `__tools` node metadata key in `getGraph()` and `getGraphAsync()`, matching Python, so graph viewers such as Studio can show which tools it runs.

- [#3118](https://github.com/langchain-ai/langgraphjs/pull/3118) [`7ab1b8d`](https://github.com/langchain-ai/langgraphjs/commit/7ab1b8d840c068c2593fea4683899508d93e6b33) Thanks [@eliornl](https://github.com/eliornl)! - fix(langgraph): stop reporting a paused tool as failed on the tools stream
  
  A tool that calls `interrupt()`, or whose run is drained, no longer emits `on_tool_error` on the `tools` stream mode. The tool is paused, not failed: on resume it runs again and emits `on_tool_start` and `on_tool_end`. `ToolNode` now re-throws a drain, as it already did an interrupt, instead of turning it into an error `ToolMessage`.
- Updated dependencies [[`2a97004`](https://github.com/langchain-ai/langgraphjs/commit/2a9700476810507d2b3a224d0383272f2d69f8f6), [`e0109cb`](https://github.com/langchain-ai/langgraphjs/commit/e0109cb5711f42c8c4986a61967d2a7634a4ef0a), [`b5f96bd`](https://github.com/langchain-ai/langgraphjs/commit/b5f96bdac43542a053a80cb4b056d710cf46393c), [`3aa46f1`](https://github.com/langchain-ai/langgraphjs/commit/3aa46f1075a7a2975461dc4b42f86867def9a139), [`a181b4d`](https://github.com/langchain-ai/langgraphjs/commit/a181b4d95501a41b949e1f9f1dea9ed055a50147), [`5e7fa49`](https://github.com/langchain-ai/langgraphjs/commit/5e7fa49a0c3bfa3c68aff4e982483f098062ba8e), [`204fc6f`](https://github.com/langchain-ai/langgraphjs/commit/204fc6fa7c5d6c427a2a85f6ec5c6219afac5efc), [`918f958`](https://github.com/langchain-ai/langgraphjs/commit/918f958768c69d952769fcb979844490b7b40ded), [`3c632fa`](https://github.com/langchain-ai/langgraphjs/commit/3c632fa2aa2d7e35f2540f556d8318f157ebe306), [`a73261d`](https://github.com/langchain-ai/langgraphjs/commit/a73261dd575f4a8a84058a241cd60ccabdb08ccf), [`b5f96bd`](https://github.com/langchain-ai/langgraphjs/commit/b5f96bdac43542a053a80cb4b056d710cf46393c), [`b5f96bd`](https://github.com/langchain-ai/langgraphjs/commit/b5f96bdac43542a053a80cb4b056d710cf46393c), [`b5f96bd`](https://github.com/langchain-ai/langgraphjs/commit/b5f96bdac43542a053a80cb4b056d710cf46393c), [`b5f96bd`](https://github.com/langchain-ai/langgraphjs/commit/b5f96bdac43542a053a80cb4b056d710cf46393c), [`2965bc1`](https://github.com/langchain-ai/langgraphjs/commit/2965bc1083945c16f38cdc9ef427991d7af11ff6)]:
  - @langchain/langgraph-checkpoint@1.2.2
  - @langchain/langgraph-sdk@1.12.9

## 1.5.3

### Patch Changes

- [#3125](https://github.com/langchain-ai/langgraphjs/pull/3125) [`e24ec8c`](https://github.com/langchain-ai/langgraphjs/commit/e24ec8c3ff3cf4191c4988e84a26c405816976cd) Thanks [@eliornl](https://github.com/eliornl)! - Change the default `DeltaChannel` snapshot frequency from 1000 to 100 updates, matching Python. Channels now persist full snapshots more frequently to reduce replay latency at the cost of increased storage. Set `snapshotFrequency: 1000` explicitly to retain the previous cadence.
- Updated dependencies [[`f3dfbb2`](https://github.com/langchain-ai/langgraphjs/commit/f3dfbb2c3f6c4ff5d30aceca027ab19fca021bde)]:
  - @langchain/langgraph-sdk@1.12.8

## 1.5.2

### Patch Changes

- [#3022](https://github.com/langchain-ai/langgraphjs/pull/3022) [`a17f609`](https://github.com/langchain-ai/langgraphjs/commit/a17f6098a853d1051c810f2c8dffa15e4de8f083) Thanks [@richardscarrott](https://github.com/richardscarrott)! - Depend on `@langchain/protocol` 0.0.20, the version `@langchain/langgraph-sdk` uses, so installs resolve a single copy and the protocol event types stay compatible.
- Updated dependencies [[`6e84570`](https://github.com/langchain-ai/langgraphjs/commit/6e845706b9a7d12f85e9477722908cc9f7003521), [`a17f609`](https://github.com/langchain-ai/langgraphjs/commit/a17f6098a853d1051c810f2c8dffa15e4de8f083)]:
  - @langchain/langgraph-checkpoint@1.2.1
  - @langchain/langgraph-sdk@1.12.6

## 1.5.1

### Patch Changes

- [#3017](https://github.com/langchain-ai/langgraphjs/pull/3017) [`61b0049`](https://github.com/langchain-ai/langgraphjs/commit/61b00495dd13da035d6c92a68f3294f60ca54bd7) Thanks [@eliornl](https://github.com/eliornl)! - A field that changes from a DeltaChannel to a plain reducer, for example to `MessagesAnnotation`, keeps its value on threads written under the DeltaChannel: reads rebuild it from the stored writes instead of returning the empty default, and the next run adds to it instead of replacing it.

- [#3027](https://github.com/langchain-ai/langgraphjs/pull/3027) [`af7e421`](https://github.com/langchain-ai/langgraphjs/commit/af7e421cd35766296cef05d9cdc50b12a794fbeb) Thanks [@eliornl](https://github.com/eliornl)! - With `durability: "exit"`, resuming parallel interrupts one at a time no longer applies a finished task's output twice: the save at exit keeps only the writes made during that run, instead of storing the ones loaded with the checkpoint again under new indexes.

- [#2986](https://github.com/langchain-ai/langgraphjs/pull/2986) [`53cc627`](https://github.com/langchain-ai/langgraphjs/commit/53cc6274ee6cdb0ad7cfbbc3cc53e6f6b1af4410) Thanks [@byhow](https://github.com/byhow)! - When one answer in a multi-answer resume fails its interrupt's `responseSchema`, the other tasks in the step now finish before the `ZodError` is thrown, instead of being aborted. A task aborted after its side effects kept its answer and ran again on the next resume. The error is unchanged, and the new `isInvalidResume(error)` tells it apart from other errors, as `is_invalid_resume` does in langgraph (Python).

- [#3038](https://github.com/langchain-ai/langgraphjs/pull/3038) [`bc01023`](https://github.com/langchain-ai/langgraphjs/commit/bc010237d9904bedf411c965d14343222e300d74) Thanks [@eliornl](https://github.com/eliornl)! - `messagesStateReducer` and `messagesDeltaReducer` store message chunks as their non-chunk class, as Python's `add_messages` does. A graph run with `streamMode: "messages"` or `streamEvents` now checkpoints the same `AIMessage` as `invoke`, without a duplicate `tool_call_chunks` copy of every tool call, and an in-place edit to `tool_calls` (for example a rejected call in `humanInTheLoopMiddleware`) is no longer undone when the thread is reloaded.

- [#3028](https://github.com/langchain-ai/langgraphjs/pull/3028) [`ec1854a`](https://github.com/langchain-ai/langgraphjs/commit/ec1854a53bc5c6d88f3922a80085ca05678d4532) Thanks [@eliornl](https://github.com/eliornl)! - Resuming after some parallel interrupts were answered no longer reruns the nodes and `task()` calls that already finished, in a subgraph or when the resume is sent with the id of the thread's latest checkpoint. Finished tasks now rerun only on time travel, or on a resume at a checkpoint the thread has moved past.
- Updated dependencies [[`2e1fe5b`](https://github.com/langchain-ai/langgraphjs/commit/2e1fe5b3fffd87b2f7ba260da3726a2c03c2f72f), [`0acf88d`](https://github.com/langchain-ai/langgraphjs/commit/0acf88db9fdc6441c8b3a162b7a328b9b91e115e), [`9cc54cc`](https://github.com/langchain-ai/langgraphjs/commit/9cc54cce575ae00deb0bb5946aa457f44f485427), [`4690a5b`](https://github.com/langchain-ai/langgraphjs/commit/4690a5b9a59f4f96790fdce45160f744272ca054)]:
  - @langchain/langgraph-sdk@1.12.5

## 1.5.0

### Minor Changes

- [#2961](https://github.com/langchain-ai/langgraphjs/pull/2961) [`1631fd8`](https://github.com/langchain-ai/langgraphjs/commit/1631fd895723c4553345ceb5d9fc425b68bda959) Thanks [@soarez](https://github.com/soarez)! - order parallel writes by task path, like langgraph (Python) — one sort key for live execution and every saver, instead of the task-id order [#2544](https://github.com/langchain-ai/langgraphjs/issues/2544) added for DeltaChannel writes
  
  When two or more tasks in one superstep write the same `DeltaChannel`, their writes are now applied and replayed in `(task_path, task_id, idx)` order — the order Python's langgraph#8544 established — instead of task-id order. Task ids are uuid5 hashes that include the checkpoint id, so the old order permuted parallel writers from run to run and disagreed with Python.
  
  - `BaseCheckpointSaver.putWrites` takes an optional `taskPath` (the serialized task path, `taskPathStr`), and `getTuple`/`list` must return `pendingWrites` in the new `writesSortKey` order. `writesSortKey` and `compareWritesSortKeys` are new exports of `@langchain/langgraph-checkpoint`; every saver (memory, SQLite, Postgres, Redis incl. ShallowRedisSaver, MongoDB) stores the path and sorts in JS — no database collation is involved.
  - SQLite and Postgres gain a `task_path` column (migrated automatically on `setup()`; read-only pre-column SQLite databases keep reading, with their rows keeping the old order). Redis and MongoDB documents gain a `task_path` field. Rows written before the upgrade keep their old order.
  - Exit-durability resumes replay delta writes in live order (port of langgraph#9114): the resumed superstep's writes interleave with the loaded ones by task path, later supersteps sort after every real write, and writes loaded with the checkpoint are no longer stored twice.
  - `bulkUpdateState` seals the first update superstep: DeltaChannels touched by the base checkpoint's pending writes (and whose version moved) snapshot on the update checkpoint, so a finished sibling's writes and the update's can't replay in the wrong order (partial port of langgraph#8548).
  - `bulkUpdateState`/`updateState` update tasks carry `(__interrupt__, i)` task paths, as in langgraph#9128, so several updates in one superstep writing the same DeltaChannel replay in the order given.
  - Send task paths become `[PUSH, i, false]` and node-error-handler paths become `[*failedTask.path[:3], "node_error_handler", false]` (the failed task's first three path elements), matching Python's shapes — `langgraph_path` task metadata changes accordingly, and task ids of functional `task()` calls under a Send or handler task change with them. The SDK's Send-task detection accepts both the old and new shapes.
  
  Upgrade notes:
  
  - `PostgresSaver`: run `setup()` once after upgrading, from one process, before the new version serves traffic. The `task_path` column comes from the first new migration since the saver shipped, and until it runs, reads and writes fail with `column "task_path" does not exist`. Several processes running `setup()` at once on a database that still needs the migration can fail with a duplicate key error on `checkpoint_migrations`.
  - Third-party checkpoint savers remain source-compatible but must now persist the `taskPath` they are given and return `pendingWrites` in `writesSortKey` order; the conformance suite's new base tests enforce this. A saver that ignores the new argument replays in task-id order and can rebuild a different DeltaChannel value than the run produced.
  - An incomplete superstep containing stored delta writes that must interleave with resumed or retried task writes is affected by the upgrade, whether the incompleteness came from an interrupt, a task error, a crash, or a drain: finish such threads with the old runtime before upgrading writers. A single interrupted node with no finished delta-writing siblings is safe to resume. The same applies to resuming work that includes functional `task()` calls under a Send or error-handler task, whose child task ids change.
  - `@langchain/langgraph-checkpoint` 1.2.0 must be released before any package requiring its new exports; the consumers' minimum ranges are raised accordingly.

### Patch Changes

- [#2980](https://github.com/langchain-ai/langgraphjs/pull/2980) [`5c81e5f`](https://github.com/langchain-ai/langgraphjs/commit/5c81e5fefe50d262a112814fa819a8178ad4c38c) Thanks [@eliornl](https://github.com/eliornl)! - A node served from the node cache now saves its writes like a node that ran. They were applied but never saved, so a `DeltaChannel` read back without them once the state was loaded again, under every durability. A cache hit is still streamed as cached and isn't written back to the cache.

- [#2989](https://github.com/langchain-ai/langgraphjs/pull/2989) [`7789c52`](https://github.com/langchain-ai/langgraphjs/commit/7789c52f9404bcc7581c5ade1b332d9654fd7214) Thanks [@eliornl](https://github.com/eliornl)! - An exit-durability run that starts from a checkpoint the thread has moved past, addressed by `checkpoint_id`, no longer stores its `DeltaChannel` writes on that checkpoint, where the branch that already grew from it read them too. The run now snapshots the channels it wrote instead.

- [#2969](https://github.com/langchain-ai/langgraphjs/pull/2969) [`5a4f831`](https://github.com/langchain-ai/langgraphjs/commit/5a4f83146c3c33961a908216e7792650ca3f5256) Thanks [@eliornl](https://github.com/eliornl)! - fix(langgraph): a checkpoint save now waits for the DeltaChannel writes the run sent before it and is skipped if one of them failed, so a failed write no longer leaves the channel reading back without it.

- [#2974](https://github.com/langchain-ai/langgraphjs/pull/2974) [`0dc519c`](https://github.com/langchain-ai/langgraphjs/commit/0dc519cf91d4c9eb13752fab6dbc092342b79027) Thanks [@eliornl](https://github.com/eliornl)! - fix(langgraph): a DeltaChannel no longer reads back writes from another branch. The first checkpoint of a new branch snapshots the delta channels its base has pending writes for, an `updateState` on a checkpoint the thread moved past stores none of its writes there, and a replay of such a checkpoint forks before storing a `Command`'s writes.

- [#2981](https://github.com/langchain-ai/langgraphjs/pull/2981) [`3f763ae`](https://github.com/langchain-ai/langgraphjs/commit/3f763aefe408b422364064922590b5416b567eba) Thanks [@eliornl](https://github.com/eliornl)! - A run's input to a DeltaChannel input channel of a raw `Pregel` graph reads back only on the checkpoints built from it. With `"sync"` or `"async"` durability it was saved as the starting checkpoint's own state: on a new thread the first run's input was lost, the previous run's last checkpoint read the next run's input, and a run from an older checkpoint leaked its input into the branch that already grew from it. Now the input is stored on the starting checkpoint under its own task id, or, on a new thread or an addressed checkpoint, the input checkpoint snapshots the channel. Threads saved before this keep the input already stored on their checkpoints.

- [#2983](https://github.com/langchain-ai/langgraphjs/pull/2983) [`f9cfb1e`](https://github.com/langchain-ai/langgraphjs/commit/f9cfb1e4d76bdfc250cd4763d59d59392adc6c51) Thanks [@eliornl](https://github.com/eliornl)! - A fork from a checkpoint before a DeltaChannel's first write no longer starts the channel's subscribers that never ran. The fork's snapshot gave the channel its first version, and a node subscribed to it ran on the empty value before the node that writes it.

- [#2973](https://github.com/langchain-ai/langgraphjs/pull/2973) [`800ed57`](https://github.com/langchain-ai/langgraphjs/commit/800ed570f604b0eb1cb29b62ef8866edc29ddcc8) Thanks [@eliornl](https://github.com/eliornl)! - fix(langgraph): `updateState` saves `counters_since_delta_snapshot` on every checkpoint it creates, so the next run keeps counting from it instead of from zero and DeltaChannels snapshot on schedule after an update.

- [#2982](https://github.com/langchain-ai/langgraphjs/pull/2982) [`7a01526`](https://github.com/langchain-ai/langgraphjs/commit/7a01526f07d165c14f09fd62217eed956b25c4de) Thanks [@eliornl](https://github.com/eliornl)! - An `Overwrite` through `updateState` snapshots the DeltaChannel it resets on the checkpoint the update saves, as a node's `Overwrite` does in the loop. The value already read back right; reads of that checkpoint and the ones after it no longer walk back past the reset.

- [#3009](https://github.com/langchain-ai/langgraphjs/pull/3009) [`f07064c`](https://github.com/langchain-ai/langgraphjs/commit/f07064c32052bef9313338a1ca0ca06794de9072) Thanks [@soarez](https://github.com/soarez)! - A drain requested right before an `interruptBefore` breakpoint now stops the run at the breakpoint. The run used to drain there instead, and resuming it with `invoke(null, config)` ran past the breakpoint, since a resume treats the next step's breakpoints as already passed.

- [#2968](https://github.com/langchain-ai/langgraphjs/pull/2968) [`8aa37d4`](https://github.com/langchain-ai/langgraphjs/commit/8aa37d4fa50255e622f5b033de61ca5d4fcbda86) Thanks [@eliornl](https://github.com/eliornl)! - fix(langgraph): exit-mode DeltaChannel writes are never stored under the null task id. A run that started at step 0 with a `Command` update, such as a new thread started with `Command({ update, goto })` under `durability: "exit"`, stored the update under `NULL_TASK_ID`, so reading or replaying that first checkpoint applied it to the DeltaChannel but not to plain channels.

- [#2975](https://github.com/langchain-ai/langgraphjs/pull/2975) [`f8e2c8b`](https://github.com/langchain-ai/langgraphjs/commit/f8e2c8b619f63588579c791d1d9bb71e94865d02) Thanks [@eliornl](https://github.com/eliornl)! - fix(langgraph): channels written in one step share one version again: `_applyWrites` mints each version once. A saver that adds a random fraction to its versions, as the Postgres and Redis savers now do, gave each channel its own, so `updateState` without `asNode` after two parallel nodes applied the update as either one instead of throwing "Ambiguous update".

- [#2969](https://github.com/langchain-ai/langgraphjs/pull/2969) [`5a4f831`](https://github.com/langchain-ai/langgraphjs/commit/5a4f83146c3c33961a908216e7792650ca3f5256) Thanks [@eliornl](https://github.com/eliornl)! - Prevent checkpointer write failures from surfacing as process-level `unhandledRejection` events before the run boundary reports them.

- [#2992](https://github.com/langchain-ai/langgraphjs/pull/2992) [`13d848e`](https://github.com/langchain-ai/langgraphjs/commit/13d848e7d47bf33881b2e40a7dea16f770155d54) Thanks [@eliornl](https://github.com/eliornl)! - Give every message written to a DeltaChannel that uses `messagesDeltaReducer` an id, so `RemoveMessage` can target it: one saved through `updateState`, a string, a `[role, content]` pair, a plain object, one inside an `Overwrite`, a raw `Pregel` input, or a `Command` forked from an older checkpoint.
- Updated dependencies [[`e827007`](https://github.com/langchain-ai/langgraphjs/commit/e827007d85d86f7a80781107f0657b5435168276), [`50f1490`](https://github.com/langchain-ai/langgraphjs/commit/50f1490bf337496d10a9faf23d679f8a37b69d2f), [`1631fd8`](https://github.com/langchain-ai/langgraphjs/commit/1631fd895723c4553345ceb5d9fc425b68bda959), [`55902f3`](https://github.com/langchain-ai/langgraphjs/commit/55902f308249f5e3a11c0404c51d8831a53df5fc)]:
  - @langchain/langgraph-checkpoint@1.2.0
  - @langchain/langgraph-sdk@1.12.4

## 1.4.21

### Patch Changes

- [#2966](https://github.com/langchain-ai/langgraphjs/pull/2966) [`0a035e1`](https://github.com/langchain-ai/langgraphjs/commit/0a035e1a6f8803cb1b5edcf06503ce75e13ca7b6) Thanks [@eliornl](https://github.com/eliornl)! - fix(langgraph): `isCommand` no longer accepts plain objects, so JSON graph input shaped like `{ lg_name: "Command", goto, update }` is treated as ordinary state input instead of a control directive. `Command` instances, including ones built by another installed copy of `@langchain/langgraph`, are still recognized. To pass a command as input, construct it with `new Command(...)`.

- [#2965](https://github.com/langchain-ai/langgraphjs/pull/2965) [`f4a7e6a`](https://github.com/langchain-ai/langgraphjs/commit/f4a7e6a7c13e5bf55e8fff62165816c7bfd92cf6) Thanks [@eliornl](https://github.com/eliornl)! - fix(langgraph): require `@langchain/langgraph-sdk` 1.12.3 or later.

## 1.4.20

### Patch Changes

- [#2923](https://github.com/langchain-ai/langgraphjs/pull/2923) [`8adc03d`](https://github.com/langchain-ai/langgraphjs/commit/8adc03d61b6b488b82c36111f249b4d290c73db7) Thanks [@eliornl](https://github.com/eliornl)! - give each update of a multi-update `bulkUpdateState` super-step its own task id, so a DeltaChannel keeps every update instead of only the first

- [#2927](https://github.com/langchain-ai/langgraphjs/pull/2927) [`46584bc`](https://github.com/langchain-ai/langgraphjs/commit/46584bc279c1b654c31748d850002f73bfbe0f7c) Thanks [@eliornl](https://github.com/eliornl)! - don't ask the checkpointer for the history of a DeltaChannel that was never written; it is empty, and the walk for it read every ancestor of the thread on every load. Only checkpoints whose metadata has `delta_writes_versioned` skip it: graphs with a DeltaChannel set it on new threads, where every DeltaChannel write has a version, so threads started by earlier versions keep reading as before. `updateState` now versions the writes it takes from the head, which also stops PostgresSaver from dropping them, and keeps the DeltaChannel writes it makes on a new thread.

- [#2954](https://github.com/langchain-ai/langgraphjs/pull/2954) [`f9483ca`](https://github.com/langchain-ai/langgraphjs/commit/f9483ca4326a38ec57cd192809f912e3c5a22ea1) Thanks [@eliornl](https://github.com/eliornl)! - exit durability no longer saves a checkpoint as its own parent when a run ends without running anything, such as replaying the newest checkpoint of a finished thread; with a DeltaChannel, reading such a thread crashed
- Updated dependencies [[`8d6e6cf`](https://github.com/langchain-ai/langgraphjs/commit/8d6e6cf169fa4750dcb33a5477a6fc65fa3d5ba8), [`413a9c7`](https://github.com/langchain-ai/langgraphjs/commit/413a9c77b647202ac87ce53a61de1e6f7a26e796), [`67cfdd2`](https://github.com/langchain-ai/langgraphjs/commit/67cfdd2cca7c752561cbb37675573d7004bba222)]:
  - @langchain/langgraph-checkpoint@1.1.6
  - @langchain/langgraph-sdk@1.12.2

## 1.4.19

### Patch Changes

- [#2906](https://github.com/langchain-ai/langgraphjs/pull/2906) [`9876bf0`](https://github.com/langchain-ai/langgraphjs/commit/9876bf0e07d31e1f3143be644d80c9e4df88f281) Thanks [@eliornl](https://github.com/eliornl)! - read a subgraph's DeltaChannel with the checkpointer the parent resolved, instead of hydrating it empty; hydrating a written DeltaChannel without a checkpointer or config now throws instead of returning an empty value; state methods resolve the checkpointer the way a run does, so a `checkpointer: false` graph no longer writes state with a checkpointer lent through the config and has no task state in `getState`, and a `checkpointer: true` graph used as a root rejects state methods with the run's error; `getState`, `getStateHistory` and `updateState` use a `checkpointer: true` subgraph's namespace as its run stores it, so reads find its state and updates are no longer lost; resuming from a subgraph checkpoint returned by `getState(config, { subgraphs: true })` now applies the resume value instead of re-firing the interrupt
- Updated dependencies [[`cca4806`](https://github.com/langchain-ai/langgraphjs/commit/cca48067b78fa9e3dc632c02a3431e74ff3f91b1), [`7343768`](https://github.com/langchain-ai/langgraphjs/commit/7343768628570b864dc50f25d0f2b38bf825ccb8)]:
  - @langchain/langgraph-sdk@1.12.1

## 1.4.18

### Patch Changes

- Updated dependencies [[`7a12289`](https://github.com/langchain-ai/langgraphjs/commit/7a12289df4ed6441171ec393da4ccfccd98d69e8)]:
  - @langchain/langgraph-sdk@1.12.0

## 1.4.18-rc.0

### Patch Changes

- Updated dependencies [[`7a12289`](https://github.com/langchain-ai/langgraphjs/commit/7a12289df4ed6441171ec393da4ccfccd98d69e8)]:
  - @langchain/langgraph-sdk@1.12.0-rc.0

## 1.4.17

### Patch Changes

- [#2861](https://github.com/langchain-ai/langgraphjs/pull/2861) [`7639085`](https://github.com/langchain-ai/langgraphjs/commit/7639085f4d8d998ea4f9cfc0de8440c77bc2f78d) Thanks [@casparb](https://github.com/casparb)! - Add `GraphCallbackHandler` with typed `handleInterrupt` and `handleResume` events through normal callback configuration, matching Python graph lifecycle behavior. Lifecycle callbacks are awaited before terminal chain callbacks and work independently of stream mode.

## 1.4.16

### Patch Changes

- [#2824](https://github.com/langchain-ai/langgraphjs/pull/2824) [`e75f6a0`](https://github.com/langchain-ai/langgraphjs/commit/e75f6a08e96f65d201a0bb501a97e00bcffe83a2) Thanks [@eliornl](https://github.com/eliornl)! - feat(langgraph): add `responseSchema` option to `interrupt()`
  
  `interrupt(value, { responseSchema })` lets a graph declare the shape of the
  value it expects on resume. A Zod schema validates the resume value and the
  parsed result is what `interrupt()` returns; a raw JSON Schema object is passed
  through as-is. The schema is surfaced on `Interrupt.response_schema` so clients
  such as Studio can render a typed form instead of a free-form JSON editor.
  Omitting the option keeps today's behavior.
- Updated dependencies [[`e75f6a0`](https://github.com/langchain-ai/langgraphjs/commit/e75f6a08e96f65d201a0bb501a97e00bcffe83a2)]:
  - @langchain/langgraph-sdk@1.11.1

## 1.4.15

### Patch Changes

- [#2794](https://github.com/langchain-ai/langgraphjs/pull/2794) [`83a4b62`](https://github.com/langchain-ai/langgraphjs/commit/83a4b62be99488f17f3d7370a064f635e7c05a2e) Thanks [@hntrl](https://github.com/hntrl)! - feat(langgraph): add per-node `tracePolicy` input/output processors and `omitPayload`
  
  Transform the payloads recorded on a node's own trace run while retaining its span and timing. Processors receive raw values and fall back to the original payload if they throw. Graph state, root runs, and child runs remain unchanged when processors do not mutate their arguments.
  
  Matches Python's callback-level behavior: transforms also affect chain events and message streaming, so omitting outputs can suppress messages returned directly by nodes and omitting inputs can affect message deduplication.
- Updated dependencies [[`3234c69`](https://github.com/langchain-ai/langgraphjs/commit/3234c69530416e2709bf54c53472e640864e7de4), [`3234c69`](https://github.com/langchain-ai/langgraphjs/commit/3234c69530416e2709bf54c53472e640864e7de4), [`11a4535`](https://github.com/langchain-ai/langgraphjs/commit/11a4535762b04f8f28cc98eb7b1e4b682b69e91a), [`2fab6fd`](https://github.com/langchain-ai/langgraphjs/commit/2fab6fda74714cd792fed24e5416cec66fdbc105), [`4fc118f`](https://github.com/langchain-ai/langgraphjs/commit/4fc118fcde8fd6d977c03c8a0a7071912df1873a), [`db4bdad`](https://github.com/langchain-ai/langgraphjs/commit/db4bdad61ddfc6c1113269b131ac2efde3eecf69), [`55fa26b`](https://github.com/langchain-ai/langgraphjs/commit/55fa26be9290fbd89a6e0acb232f04cbc6dedb22)]:
  - @langchain/langgraph-sdk@1.11.0

## 1.4.15-rc.0

### Patch Changes

- [#2794](https://github.com/langchain-ai/langgraphjs/pull/2794) [`83a4b62`](https://github.com/langchain-ai/langgraphjs/commit/83a4b62be99488f17f3d7370a064f635e7c05a2e) Thanks [@hntrl](https://github.com/hntrl)! - feat(langgraph): add per-node `tracePolicy` input/output processors and `omitPayload`
  
  Transform the payloads recorded on a node's own trace run while retaining its span and timing. Processors receive raw values and fall back to the original payload if they throw. Graph state, root runs, and child runs remain unchanged when processors do not mutate their arguments.
  
- Updated dependencies [[`2fab6fd`](https://github.com/langchain-ai/langgraphjs/commit/2fab6fda74714cd792fed24e5416cec66fdbc105)]:
  - @langchain/langgraph-sdk@1.10.3-rc.0

## 1.4.14

### Patch Changes

- [#2747](https://github.com/langchain-ai/langgraphjs/pull/2747) [`5ce7f42`](https://github.com/langchain-ai/langgraphjs/commit/5ce7f42a345f826d568c07e7a9e5783ed1dce95e) Thanks [@t3s7r](https://github.com/t3s7r)! - fix(langgraph): pushMessage emits on the streamEvents v3 messages channel

- Updated dependencies [[`dd287b4`](https://github.com/langchain-ai/langgraphjs/commit/dd287b4c872db094e2fbc87e685da005a6ccdb90)]:
  - @langchain/langgraph-sdk@1.10.1

## 1.4.13

### Patch Changes

- Updated dependencies [[`f8bdf16`](https://github.com/langchain-ai/langgraphjs/commit/f8bdf16d4fe23a79e945ea5dc6f86bbf09abb77d), [`cef10ab`](https://github.com/langchain-ai/langgraphjs/commit/cef10ab35cefea12c36a8864cdf12f51c7553975)]:
  - @langchain/langgraph-sdk@1.10.0

## 1.4.12

### Patch Changes

- [#2714](https://github.com/langchain-ai/langgraphjs/pull/2714) [`a2a59ec`](https://github.com/langchain-ai/langgraphjs/commit/a2a59ec6f8fdd93d4520d86fceab8a234dacf978) Thanks [@hntrl](https://github.com/hntrl)! - Update checkpoint integrations to require the patched checkpoint serializer release.

- Updated dependencies [[`a2a59ec`](https://github.com/langchain-ai/langgraphjs/commit/a2a59ec6f8fdd93d4520d86fceab8a234dacf978)]:
  - @langchain/langgraph-checkpoint@1.1.5

## 1.4.11

### Patch Changes

- [#2706](https://github.com/langchain-ai/langgraphjs/pull/2706) [`eaa5472`](https://github.com/langchain-ai/langgraphjs/commit/eaa5472fa480fad2671659d1c9ed0686a55d42bd) Thanks [@zduric-langchain](https://github.com/zduric-langchain)! - fix(langgraph): dedupe merged callback handlers by identity

  `mergeCallbacks` concatenated `handlers` and `inheritableHandlers` while
  deduping `tags`, so a handler inherited by both the ambient and the explicit
  config picked up an extra registration at every graph boundary. With tracing
  on, a nested `streamMode: "messages"` run delivered every token twice.

- Updated dependencies [[`3ce9f8d`](https://github.com/langchain-ai/langgraphjs/commit/3ce9f8d11dd64b1d091a25162603c49e6f4a426f), [`51b4202`](https://github.com/langchain-ai/langgraphjs/commit/51b42020f7c730a15193aa907056881e3d961924), [`a86f813`](https://github.com/langchain-ai/langgraphjs/commit/a86f813954e010fbf30711c37baa5c53444613d5)]:
  - @langchain/langgraph-sdk@1.9.30

## 1.4.10

### Patch Changes

- [#2690](https://github.com/langchain-ai/langgraphjs/pull/2690) [`00f68a1`](https://github.com/langchain-ai/langgraphjs/commit/00f68a1b002d820b95129bcdaf387d2678ead6f0) Thanks [@saad-supports-langchain](https://github.com/saad-supports-langchain)! - fix(langgraph): keep `context` values out of tracer-derived metadata

## 1.4.9

### Patch Changes

- [#2653](https://github.com/langchain-ai/langgraphjs/pull/2653) [`7880055`](https://github.com/langchain-ai/langgraphjs/commit/7880055ac7303483e424380cdd52f54cd094e311) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(langgraph): checkpoint Topic as a flat values list

  Match Python Topic checkpoints so Host JS graphs no longer put `__pregel_tasks: [[], []]` through the Python checkpointer. Keep reading legacy `[seen, values]` checkpoints for restore compatibility.

## 1.4.8

### Patch Changes

- [#2604](https://github.com/langchain-ai/langgraphjs/pull/2604) [`42ec394`](https://github.com/langchain-ai/langgraphjs/commit/42ec39460bfe0c3be017fb043c668c3204c8a175) Thanks [@hntrl](https://github.com/hntrl)! - fix(pregel): wait for completed-superstep persistence with sync durability

- Updated dependencies [[`f326b89`](https://github.com/langchain-ai/langgraphjs/commit/f326b89365043bfa846e0b428564bcafafab4aaa), [`c201256`](https://github.com/langchain-ai/langgraphjs/commit/c201256b27d55c9aa333d3d15f6ec16c2fd7de9b)]:
  - @langchain/langgraph-sdk@1.9.26

## 1.4.7

### Patch Changes

- [#2571](https://github.com/langchain-ai/langgraphjs/pull/2571) [`85ba859`](https://github.com/langchain-ai/langgraphjs/commit/85ba859b6f60f4bf193d3313fa24149efe05491b) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(langgraph): drop unused zod-to-json-schema peer dependency

  Remove the vestigial `zod-to-json-schema` (and its `peerDependenciesMeta`/dev) declarations. JSON Schema generation now flows through `@langchain/core`'s Zod v3/v4 interop (`toJsonSchema`), so the old `zod-to-json-schema@^3.x` peer (which pins `zod@^3.24.1`) is no longer needed and was the last source of install-time peer conflicts with Zod v4. Closes [#1706](https://github.com/langchain-ai/langgraphjs/issues/1706).

## 1.4.6

### Patch Changes

- [`03a0d8b`](https://github.com/langchain-ai/langgraphjs/commit/03a0d8b8632082e6dbf4a96fcf37f8f67151b74f) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(langgraph): emit valid UUIDs for exit-mode delta task_ids

  Exit-mode DeltaChannel writes used a step-prefixed synthetic task id that produced a 6-segment string Postgres rejects for `checkpoint_writes.task_id uuid` in LangGraph API. Embed the superstep in the first UUID group instead, matching langchain-ai/langgraph#8165.

- Updated dependencies [[`0558e47`](https://github.com/langchain-ai/langgraphjs/commit/0558e472b7697304c62cb6fe69cc3005e8e1a457), [`091a46f`](https://github.com/langchain-ai/langgraphjs/commit/091a46f32ddd3a85ee89e35fb9ea953dfc4cf8b4)]:
  - @langchain/langgraph-sdk@1.9.25
  - @langchain/langgraph-checkpoint@1.1.3

## 1.4.5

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

## 1.4.4

### Patch Changes

- [#2552](https://github.com/langchain-ai/langgraphjs/pull/2552) [`d662cbb`](https://github.com/langchain-ai/langgraphjs/commit/d662cbbc63eebdf1312e57d41908da1b9018e783) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(langgraph): isolate concurrent singleton-agent invocations by thread

  `ensureLangGraphConfig` ignores the ambient `AsyncLocalStorage` `configurable`
  on root-level invokes that supply an invoke-time `thread_id` and have no nesting
  keys (ignoring graph-bound `.withConfig()` defaults). On a fresh top-level run
  the ambient `configurable` can belong to another concurrent invocation, so its
  keys — internal scratchpad/task-input as well as user keys like
  `tenant_id`/`user_id` — must not leak in; values the caller wants arrive through
  the explicit (bound + invoke-time) configs. Ambient nesting (`__pregel_read__`)
  and bound child graphs invoked from parent tasks are unaffected. This prevents
  cross-invocation leakage between concurrent `invoke()` calls on a shared compiled
  graph (e.g. BullMQ workers with `concurrency > 1`). Complements the config-merge
  fix that stopped shared graph-bound `metadata`/`configurable` objects from being
  mutated across invocations
  ([#2040](https://github.com/langchain-ai/langgraphjs/issues/2040)).

- [#2553](https://github.com/langchain-ai/langgraphjs/pull/2553) [`1c2aa5b`](https://github.com/langchain-ai/langgraphjs/commit/1c2aa5bfeacd8b7463e3d5b6010daee26e9217e0) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(langgraph): recognize JSON-erased `Overwrite` values across runtimes

  `Overwrite` already survives JSON serialization in JS because `Overwrite.toJSON()`
  emits the canonical `{ "__overwrite__": value }` sentinel. `_getOverwriteValue`
  now additionally recognizes the discriminator form `{ "type": "__overwrite__",
value }` produced when a typed `Overwrite` from another runtime (e.g. a Python
  dataclass routed through the LangGraph API server) is serialized and its type is
  erased. This keeps `Overwrite` (and `DeltaChannel`) semantics intact across
  cross-runtime JSON boundaries. These delta-channel APIs remain Beta.

## 1.4.3

### Patch Changes

- [#2544](https://github.com/langchain-ai/langgraphjs/pull/2544) [`4487214`](https://github.com/langchain-ai/langgraphjs/commit/448721449f0801009ba76b03dd2e9c16f900bbba) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(langgraph): make concurrent DeltaChannel writes deterministic on replay

  Concurrent same-superstep writes to a `DeltaChannel` could reconstruct from a
  checkpoint differently than they were applied live, because live execution
  ordered them by task path while savers replayed them by task id. This fixes that
  divergence in two complementary ways:

  - Plain concurrent writes are now applied in the canonical `(task_id, idx)`
    order on both paths: `_applyWrites` orders them that way live, and the
    `getDeltaChannelHistory` walk enforces the same order so reconstruction
    matches live for every saver (Postgres, SQLite, MongoDB, Redis, and custom).
  - An `Overwrite` now wins its entire super-step: every sibling write in the same
    step — before AND after the `Overwrite` — is discarded, matching
    `BinaryOperatorAggregate`. This makes the result independent of the (unstable)
    ordering of concurrent fan-in writes; previously a plain write that landed
    after an `Overwrite` in the same step was still folded in.

  To keep reconstruction in sync with this `Overwrite` rule, any `DeltaChannel`
  that sees an `Overwrite` in a super-step is now force-snapshotted at the next
  checkpoint (and, under `"exit"` durability, in the final checkpoint). The
  post-overwrite value is materialized into `channel_values`, so a cold read seeds
  from that snapshot and never has to replay across the reset — making live and
  reconstructed state identical without changing the sparse-replay history shape.
  These delta-channel APIs remain Beta.

- [#2531](https://github.com/langchain-ai/langgraphjs/pull/2531) [`38cfe01`](https://github.com/langchain-ai/langgraphjs/commit/38cfe01ff02490ff6bcc86c66708ef671f2e0d4b) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(langgraph): merge instead of overwrite in `ensureLangGraphConfig`

  `ensureLangGraphConfig` now per-key merges `callbacks`, `tags`, `metadata`,
  and `configurable` across configs instead of last-write-wins, so values
  bound via `.withConfig({...})` survive when a later (e.g. invoke-time)
  config supplies other keys. The merged dicts are fresh objects, fixing a
  by-reference mutation of shared base configs. Also drops the now-redundant
  `combineCallbacks` workaround in `streamEvents`, which double-registered and
  double-fired graph-bound callbacks.

- [#2531](https://github.com/langchain-ai/langgraphjs/pull/2531) [`38cfe01`](https://github.com/langchain-ai/langgraphjs/commit/38cfe01ff02490ff6bcc86c66708ef671f2e0d4b) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(langgraph): preserve namespace nesting for imperative graph invokes

  When a compiled graph is invoked from inside another graph's running task
  (e.g. a tool body calling `subAgent.invoke(...)`), the surrounding task
  context — including the langgraph-internal nesting keys (`__pregel_read`,
  `__pregel_stream`, `checkpoint_ns`, the checkpoint map) — is propagated
  implicitly via `AsyncLocalStorage`. The base `Runnable.stream` calls
  langchain-core's `ensureConfig`, which replaces the ambient `configurable`
  wholesale whenever the caller passes its own. Because `createAgent` always
  supplies a `configurable`, every tool-invoked sub-agent lost those keys, ran
  as a fresh root run, and had its streamed events flattened to the root
  namespace instead of nesting under the triggering task.

  `Pregel.stream` now merges the ambient `configurable` underneath the caller's
  (caller keys win per-key) when the ambient marks an active task
  (`__pregel_read` present) but the explicit `configurable` is missing it.
  Declared subgraph nodes (which already carry their own `__pregel_read`) and
  top-level runs are unaffected.

- [#2537](https://github.com/langchain-ai/langgraphjs/pull/2537) [`be09666`](https://github.com/langchain-ai/langgraphjs/commit/be096663f42fe7ea9355d6c0def4854e657866d8) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(langgraph): dispatch stream messages handler inline

  The v3 `messages` handler (`StreamProtocolMessagesHandler`, which powers
  `run.messages`) only performs a synchronous `push()` onto the run's stream, but
  its callbacks were dispatched on LangChain's background callback queue (the
  default `awaitHandlers === false`). A model or tool call inside a nested or
  parallel task could therefore flush its `messages` chunk _after_ the Pregel
  loop returned and sealed the stream, where `IterableReadableWritableStream.push`
  silently drops chunks once closed. This surfaced as empty per-message streams
  (`sub.messages`) for subagents dispatched in parallel from a single tools step.

  The handler now sets `awaitHandlers = true` so its callbacks run inline — every
  push happens during the originating model/chain call while the stream is still
  open. This avoids the global over-wait, fake-timer deadlock, and error-path
  unhandled rejections that a blanket `awaitAllCallbacks()` drain before close
  would have introduced.

- [#2531](https://github.com/langchain-ai/langgraphjs/pull/2531) [`38cfe01`](https://github.com/langchain-ai/langgraphjs/commit/38cfe01ff02490ff6bcc86c66708ef671f2e0d4b) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(langgraph): forward task metadata and name subagents via lc_agent_name

  `mapDebugTasks` now forwards filtered user-meaningful task config metadata
  (including `lc_agent_name`) onto `tasks` stream payloads. The lifecycle
  transformer uses that metadata to set subagent `graph_name` from
  `lc_agent_name` and recover `cause: { type: "toolCall", tool_call_id }`
  from parent tool-dispatch tasks. Adds the shared `EXCLUDED_METADATA_KEYS`
  constant to `@langchain/langgraph-checkpoint`. Ports langgraph#7928.

- [#2549](https://github.com/langchain-ai/langgraphjs/pull/2549) [`bc667a9`](https://github.com/langchain-ai/langgraphjs/commit/bc667a998ae9909d15795387dad45048e8947219) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(langgraph): support DeltaChannel fields in StateSchema

  Add a `DeltaValue` state field (and a `MessagesDeltaValue` prebuilt) so a
  `DeltaChannel` can be declared via `StateSchema`, not just `Annotation.Root` or
  a raw channel map. `StateSchema` now maps `DeltaValue` to a `DeltaChannel`
  (forwarding `snapshotFrequency` and the value-schema default) and validates its
  inputs/`Overwrite` updates like `ReducedValue`.

- Updated dependencies [[`4487214`](https://github.com/langchain-ai/langgraphjs/commit/448721449f0801009ba76b03dd2e9c16f900bbba), [`2134c8a`](https://github.com/langchain-ai/langgraphjs/commit/2134c8a2c0bc8dd2ebea33e1191c8dd0c4b83236), [`38cfe01`](https://github.com/langchain-ai/langgraphjs/commit/38cfe01ff02490ff6bcc86c66708ef671f2e0d4b)]:
  - @langchain/langgraph-checkpoint@1.1.2
  - @langchain/langgraph-sdk@1.9.23

## 1.4.2

### Patch Changes

- [#2527](https://github.com/langchain-ai/langgraphjs/pull/2527) [`9e114e5`](https://github.com/langchain-ai/langgraphjs/commit/9e114e55d362a874878a817740de42fd62ae9db7) Thanks [@christian-bromann](https://github.com/christian-bromann)! - chore(deps): remove uuid dependency in favor of embedded uuid in core

  Replace direct `uuid` package imports with `@langchain/core/utils/uuid` across
  langgraph packages to deduplicate dependencies and align with @langchain/core's
  embedded UUID utilities.

- Updated dependencies [[`ba31f04`](https://github.com/langchain-ai/langgraphjs/commit/ba31f045d1d458a456c6f6441e8ee81d32c5c700), [`e7e8035`](https://github.com/langchain-ai/langgraphjs/commit/e7e8035fadca5f0d4cbc55bbbb77e65878ab2952), [`9e114e5`](https://github.com/langchain-ai/langgraphjs/commit/9e114e55d362a874878a817740de42fd62ae9db7)]:
  - @langchain/langgraph-sdk@1.9.22
  - @langchain/langgraph-checkpoint@1.1.1

## 1.4.1

### Patch Changes

- [#2520](https://github.com/langchain-ai/langgraphjs/pull/2520) [`2da5c33`](https://github.com/langchain-ai/langgraphjs/commit/2da5c3374f7b91ba0afa607c507e2ff1591baca7) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(state): validate Zod state updates from nodes

  Validate node return values and Command updates against Zod state schema
  constraints before applying them to graph state.

  Fixes [#2519](https://github.com/langchain-ai/langgraphjs/issues/2519)

- [#2511](https://github.com/langchain-ai/langgraphjs/pull/2511) [`ef04db3`](https://github.com/langchain-ai/langgraphjs/commit/ef04db316d680ab32b812c88cadda75638294dd3) Thanks [@christian-bromann](https://github.com/christian-bromann)! - feat(ToolNode): forward graph state to tools via `runtime.state`

  `ToolNode` now forwards its input to each tool through the second argument as `runtime.state`. When using `ToolNode` as a node in a LangGraph graph, this gives tools access to the current graph state for workflows that need tool-call support in LangGraph proper. Tools can type the second parameter as `ToolRuntime<StateType>` from `@langchain/core/tools` and read `runtime.state` directly. This works in every runtime, including web browsers, and removes the need for `getCurrentTaskInput()` (which relies on `node:async_hooks`/`AsyncLocalStorage`). `getCurrentTaskInput(config)` continues to work for backwards compatibility.

- Updated dependencies [[`3855985`](https://github.com/langchain-ai/langgraphjs/commit/3855985dd049739f145295d236ce6aa02ae2fb0e), [`7c3e9e9`](https://github.com/langchain-ai/langgraphjs/commit/7c3e9e93f3c7ec1dc654dac8ee8c03562ee8337b), [`17c44a3`](https://github.com/langchain-ai/langgraphjs/commit/17c44a38b7478e2bc4fe908a54c78ef33fb68ba3)]:
  - @langchain/langgraph-sdk@1.9.21

## 1.4.0

### Minor Changes

- [#2449](https://github.com/langchain-ai/langgraphjs/pull/2449) [`d12d269`](https://github.com/langchain-ai/langgraphjs/commit/d12d2693308e37951266bc8197daa656daa6e2aa) Thanks [@christian-bromann](https://github.com/christian-bromann)! - Add cooperative, between-superstep graph draining via `RunControl`.

  A new `RunControl` (exported from `@langchain/langgraph`) exposes
  `requestDrain(reason)` plus read-only `drainRequested` / `drainReason`. Pass it
  through the new `control` option on `invoke` / `stream` / `streamEvents` (and the
  functional API). It is surfaced on `runtime.control`, so nodes can read it or call
  `requestDrain()` themselves, and it is propagated into subgraphs.

  When a drain is requested, the Pregel loop checks the flag at the top of each
  superstep (after the previous step's writes are applied and checkpointed): if more
  tasks remain it saves the checkpoint and throws the new `GraphDrained` error (also
  under `durability: "exit"`), so the run can be resumed later from the same config.
  If the graph naturally finishes on that tick it returns normally and the caller can
  inspect `control.drainRequested`. A drain requested inside a subgraph bubbles up and
  stops the parent at its next boundary. Draining never cancels work that is already
  running — pair it with an `AbortSignal` if you need a hard upper bound.

- [#2452](https://github.com/langchain-ai/langgraphjs/pull/2452) [`a8e7659`](https://github.com/langchain-ai/langgraphjs/commit/a8e7659a9d22fd84425aaf26bda88667c76b185a) Thanks [@christian-bromann](https://github.com/christian-bromann)! - Add `DeltaChannel` and the writes-history saver API (beta).

  `DeltaChannel` is a reducer channel that stores only a sentinel in checkpoint
  blobs instead of the full accumulated value, reconstructing state on read by
  replaying ancestor writes through a batch reducer. This avoids re-serializing
  the entire accumulated value at every step (e.g. long message histories).

  - `DeltaChannel(reducer, { snapshotFrequency })` in `@langchain/langgraph` —
    count-based snapshot cadence (default `snapshotFrequency=1000`) plus a
    system bound `DELTA_MAX_SUPERSTEPS_SINCE_SNAPSHOT` (default 5000, env
    `LANGGRAPH_DELTA_MAX_SUPERSTEPS_SINCE_SNAPSHOT`).
  - `messagesDeltaReducer` — a batching-invariant messages reducer that coerces
    raw object/string writes, for use with `DeltaChannel`.
  - `BaseCheckpointSaver.getDeltaChannelHistory({ config, channels })` (beta) —
    walks the parent chain returning per-channel `{ writes, seed? }`, with a
    direct-storage override in `MemorySaver`.
  - `counters_since_delta_snapshot` added to `CheckpointMetadata`; `DeltaSnapshot`
    serialization support in the JSON+ serializer.

  Reconstruction is wired through the Pregel read/execution paths (initialization,
  `getState`, `updateState`, local reads) and `exit` durability accumulates and
  anchors delta writes so threads remain reconstructible without forcing
  snapshots.

- [#2451](https://github.com/langchain-ai/langgraphjs/pull/2451) [`d65a920`](https://github.com/langchain-ai/langgraphjs/commit/d65a9209d7fad603f45562c2b28c3d25502c8318) Thanks [@christian-bromann](https://github.com/christian-bromann)! - feat(langgraph): add node-level error handlers

  `StateGraph.addNode(name, fn, { errorHandler })` now accepts a first-class
  node-level error handler. The handler runs ONLY after the failing node's
  `retryPolicy` is exhausted, so retry and handling stay decoupled. It receives a
  typed `NodeError { node, error }` and the typed node input state, can return a
  state update, and can route to a recovery branch via `new Command({ goto })`
  (saga / compensation flows).

  Failure provenance is checkpointed (via a reserved `ERROR_SOURCE_NODE` write) so
  handlers observe the same context after a checkpoint resume. Uncaught node
  errors without a handler still abort the run as before, and `GraphBubbleUp`
  errors (such as `interrupt()`) are never swallowed by a handler.

  `StateGraph.setNodeDefaults({ errorHandler })` now also accepts a graph-wide
  default handler. It is materialized at `compile()` as a single shared handler
  and invoked for every regular node that does not set its own `errorHandler`. A
  per-node handler always takes precedence, the default never catches a failure
  raised by an error-handler node itself (handler failures fail the run), and the
  default is not inherited by subgraphs.

  Ports the Python feature from langchain-ai/langgraph#7233.

- [#2450](https://github.com/langchain-ai/langgraphjs/pull/2450) [`2f6d873`](https://github.com/langchain-ai/langgraphjs/commit/2f6d87368e590ae2fc2a7990fd13cb0a5fe3c198) Thanks [@christian-bromann](https://github.com/christian-bromann)! - Add node-level timeouts.

  A `timeout` option is now supported on `StateGraph.addNode`, the functional API
  (`task`/`entrypoint`), and the `Send` constructor. Pass a number of milliseconds
  for a hard wall-clock cap, or a `TimeoutPolicy` for finer control:

  ```ts
  import { TimeoutPolicy } from "@langchain/langgraph";

  // hard wall-clock cap on each attempt
  builder.addNode("agent", agentFn, { timeout: 60_000 });

  // full control
  builder.addNode("agent", agentFn, {
    timeout: {
      runTimeout: 60_000, // hard wall-clock cap, never refreshed
      idleTimeout: 10_000, // cap on time without observable progress
      refreshOn: "auto", // "auto" | "heartbeat"
    },
  });

  // per-task override
  new Send("agent", state, { timeout: { idleTimeout: 5_000 } });
  ```

  When a timeout fires, a `NodeTimeoutError` (carrying `node`, `kind`
  (`"run"`/`"idle"`), `timeout`, `elapsed`, `runTimeout`, `idleTimeout`) is raised,
  the attempt's buffered writes are dropped, and the node's `AbortSignal` is
  aborted. `idleTimeout` is refreshed by observable progress (writes, custom
  stream-writer calls, child-task scheduling, callback events) or an explicit
  `runtime.heartbeat()` call. The timer resets per retry attempt, and
  `NodeTimeoutError` is retryable under the default retry policy.

  Ports langchain-ai/langgraph#7599, [#7646](https://github.com/langchain-ai/langgraphjs/issues/7646), and [#7659](https://github.com/langchain-ai/langgraphjs/issues/7659).

- [#2461](https://github.com/langchain-ai/langgraphjs/pull/2461) [`801d955`](https://github.com/langchain-ai/langgraphjs/commit/801d955d391f9fd9326a6696bff6c2f039883301) Thanks [@christian-bromann](https://github.com/christian-bromann)! - Add `StateGraph.setNodeDefaults()` for setting graph-wide node policy defaults (`retryPolicy`, `cachePolicy`). Per-node values passed to `addNode` always take precedence, and defaults are resolved at `compile()` time so call order does not matter. Defaults are not inherited by subgraphs. Ports Python's `set_node_defaults()` (langchain-ai/langgraph#7747).

### Patch Changes

- [#2179](https://github.com/langchain-ai/langgraphjs/pull/2179) [`01c67df`](https://github.com/langchain-ai/langgraphjs/commit/01c67dfa4dfea98509d6e1f35fa16de8c5d6a7c4) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(core): time travel replay/fork for graphs with interrupts and subgraphs

  Ports Python fixes for stale RESUME writes during replay, wrong subgraph checkpoint loading during time travel, missing fork checkpoints on replay, and direct-to-subgraph time travel.

- [#2514](https://github.com/langchain-ai/langgraphjs/pull/2514) [`9e0201d`](https://github.com/langchain-ai/langgraphjs/commit/9e0201d8bd2d85490ca49e7e62126bda32b9121b) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(schema): expose StateSchema JSON schemas for Studio introspection

  Route StateSchema runtime definitions through getJsonSchema() and
  getInputJsonSchema() so LangGraph Studio receives state, input, and
  context schemas when graphs use the StateSchema primitive.

  Fixes [#2466](https://github.com/langchain-ai/langgraphjs/issues/2466)

- [#2471](https://github.com/langchain-ai/langgraphjs/pull/2471) [`9b96f60`](https://github.com/langchain-ai/langgraphjs/commit/9b96f60af64c0d25f780cfe00c1cb7698f3b5773) Thanks [@christian-bromann](https://github.com/christian-bromann)! - perf(core): skip debug checkpoint snapshots when not streaming them

  Avoid building full-state `mapDebugCheckpoint` payloads on every tick when
  no consumer subscribed to `checkpoints` or `debug` stream modes. v3
  companion checkpoint envelopes are unchanged (they come from values metadata).

- [#2472](https://github.com/langchain-ai/langgraphjs/pull/2472) [`8e06ace`](https://github.com/langchain-ai/langgraphjs/commit/8e06ace95cd2279a8cf9d350f01268a253376dc9) Thanks [@christian-bromann](https://github.com/christian-bromann)! - perf(core): index pending writes for O(1) task-prep lookups

  Build a PendingWritesIndex once per \_prepareNextTasks call so resume and
  skip-done-task checks avoid repeated linear scans over checkpointPendingWrites.

- [#2473](https://github.com/langchain-ai/langgraphjs/pull/2473) [`a8b0036`](https://github.com/langchain-ai/langgraphjs/commit/a8b0036557333d16c95dfe51ccd61ee4cfdc600b) Thanks [@christian-bromann](https://github.com/christian-bromann)! - perf(core): optimize applyWrites, interrupt seen, and channel errors

  Reduce allocations in \_applyWrites, fix O(N²) interrupt versions_seen updates,
  skip stack traces on EmptyChannelError control flow, and cache task lists in
  the pregel loop and runner.

- [#2444](https://github.com/langchain-ai/langgraphjs/pull/2444) [`4096933`](https://github.com/langchain-ai/langgraphjs/commit/4096933741e44d065e9b172f3bf86a621a88cc1e) Thanks [@christian-bromann](https://github.com/christian-bromann)! - feat(remote): add RemoteGraph v3 streaming support

  Expose the v3 `streamEvents` surface for `RemoteGraph` by adapting remote SDK thread streams to the local `GraphRunStream` shape.

- Updated dependencies [[`a8e7659`](https://github.com/langchain-ai/langgraphjs/commit/a8e7659a9d22fd84425aaf26bda88667c76b185a), [`2f6d873`](https://github.com/langchain-ai/langgraphjs/commit/2f6d87368e590ae2fc2a7990fd13cb0a5fe3c198)]:
  - @langchain/langgraph-checkpoint@1.1.0

## 1.3.7

### Patch Changes

- [#2505](https://github.com/langchain-ai/langgraphjs/pull/2505) [`cad31b4`](https://github.com/langchain-ai/langgraphjs/commit/cad31b42f001a87fcdf57c4c084c655c8762b6a5) Thanks [@christian-bromann](https://github.com/christian-bromann)! - Add the `@langchain/langgraph/stream` entrypoint — a transport-agnostic backend toolkit for building custom servers on top of the v2 streaming protocol. Alongside the existing `StreamChannel` and `convertToProtocolEvent`, it exposes subscription primitives, typed against a minimal `MatchableEvent` shape so they work on both the core `ProtocolEvent` and the wire-level `Event` from `@langchain/protocol`:

  - `inferChannel(event)` — map an event to its subscription `Channel` (named `custom:<name>` channels included).
  - `matchesSubscription(event, definition)` — decide whether a buffered event should be delivered for a `SubscribeParams` filter, honoring channel, namespace prefix/depth, and an optional `since` replay cursor.
  - `isPrefixMatch(namespace, prefix)` / `normalizeNamespaceSegment(segment)` — namespace prefix matching with dynamic-suffix normalization (e.g. `fetcher:<uuid>` matches the `fetcher` prefix).
  - `SUPPORTED_CHANNELS` / `isSupportedChannel(value)` — the recognized channel set and a guard for validating subscription requests.

- Updated dependencies [[`cad31b4`](https://github.com/langchain-ai/langgraphjs/commit/cad31b42f001a87fcdf57c4c084c655c8762b6a5)]:
  - @langchain/langgraph-sdk@1.9.19

## 1.3.6

### Patch Changes

- [`658a076`](https://github.com/langchain-ai/langgraphjs/commit/658a076d5b50af9f5b96ab99f26ed629da6e182f) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(langgraph): forward named custom stream channels consistently

  Forward remote `StreamChannel` emissions as `custom:<name>` protocol events and normalize them back to custom-channel payloads in the API session. This aligns JavaScript stream-channel forwarding with the protocol subscription shape used by remote clients, so `custom:<name>` subscriptions receive extension channel data consistently.

- Updated dependencies [[`0a0e04e`](https://github.com/langchain-ai/langgraphjs/commit/0a0e04e9ff7e82fd08411cc0094e1f94729a1e1e), [`658a076`](https://github.com/langchain-ai/langgraphjs/commit/658a076d5b50af9f5b96ab99f26ed629da6e182f), [`a9aa8d6`](https://github.com/langchain-ai/langgraphjs/commit/a9aa8d6a9b23f5f7d4c56889fa68697b1e076b31)]:
  - @langchain/langgraph-sdk@1.9.17

## 1.3.5

### Patch Changes

- [#2489](https://github.com/langchain-ai/langgraphjs/pull/2489) [`e3a1933`](https://github.com/langchain-ai/langgraphjs/commit/e3a1933a8825a515d847b38b24a0743f4d418646) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(core): keep stream chunks as three-element tuples

  Emit lightweight checkpoint envelopes as separate
  `[namespace, "checkpoints", envelope]` chunks before paired `values` chunks.
  Public `stream()` always yields `[namespace, mode, payload]`; the v3
  protocol path surfaces envelopes via `convertToProtocolEvent`.

- Updated dependencies [[`244c24e`](https://github.com/langchain-ai/langgraphjs/commit/244c24eaccff4009df7d83e4320e51a4b310b15f)]:
  - @langchain/langgraph-sdk@1.9.16

## 1.3.4

### Patch Changes

- [#2035](https://github.com/langchain-ai/langgraphjs/pull/2035) [`7c3a98b`](https://github.com/langchain-ai/langgraphjs/commit/7c3a98b23af29fee0d9f064942abb71044ed0e51) Thanks [@JadenKim-dev](https://github.com/JadenKim-dev)! - fix(core): prevent Zod schema defaults from overwriting checkpoint state in Command.update

- Updated dependencies [[`0491534`](https://github.com/langchain-ai/langgraphjs/commit/04915347128e40fc9617647cadba6b472a357d36)]:
  - @langchain/langgraph-sdk@1.9.12

## 1.3.3

### Patch Changes

- [#2037](https://github.com/langchain-ai/langgraphjs/pull/2037) [`9eb478f`](https://github.com/langchain-ai/langgraphjs/commit/9eb478ffeeda2ad9c3bff2cd0f0ac602b0a79f4f) Thanks [@pawel-twardziak](https://github.com/pawel-twardziak)! - Decouple `ContextType` generic from `configurable` in `PregelOptions` so that providing a custom context type no longer incorrectly narrows the configurable parameter.

- [#2457](https://github.com/langchain-ai/langgraphjs/pull/2457) [`91a5494`](https://github.com/langchain-ai/langgraphjs/commit/91a54947155b3fad3234001e63e20099a63ed999) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(langgraph): pass context with stateful RemoteGraph runs

  Pop `thread_id` from run `config.configurable` and forward `context` to the SDK so checkpointed remote runs accept user context without a 400 from ambiguous parameters. Closes [#1922](https://github.com/langchain-ai/langgraphjs/issues/1922).

- [#1988](https://github.com/langchain-ai/langgraphjs/pull/1988) [`6d4bf92`](https://github.com/langchain-ai/langgraphjs/commit/6d4bf927e5cf3744034205528bcd09964949d6d7) Thanks [@Axadali](https://github.com/Axadali)! - Fix race condition in IterableReadableWritableStream.push() that caused ERR_INVALID_STATE errors when streaming with multiple parallel nodes and aborting the stream.

- [#2409](https://github.com/langchain-ai/langgraphjs/pull/2409) [`101b70a`](https://github.com/langchain-ai/langgraphjs/commit/101b70aa8d7ec26ec1654ef814689b832f1e17f3) Thanks [@pragnyanramtha](https://github.com/pragnyanramtha)! - Preserve non-plain objects passed through `Send` and `Command` argument deserialization.

- [#2344](https://github.com/langchain-ai/langgraphjs/pull/2344) [`0125920`](https://github.com/langchain-ai/langgraphjs/commit/0125920a2c4a87dc1d66aaf541ea16146f8cf842) Thanks [@dependabot](https://github.com/apps/dependabot)! - chore(deps): bump uuid to 14.0.0 and keep checkpoint ID ordering stable

  Bump `uuid` from 10.x/13.x to 14.0.0 across packages. Starting with uuid 11, `v6({ clockseq })` no longer advances the sub-millisecond time counter when an explicit `clockseq` is passed, so checkpoint IDs created within the same millisecond were ordered only by `clockseq`. Since checkpoint IDs are sorted lexicographically, this broke ordering — most visibly for the negative `clockseq` used by the first ("input") checkpoint, which sorted as the newest.

  `uuid6()` now maintains its own monotonic `(msecs, nsecs)` clock (mirroring uuid 10's internal v1 behavior) so the time component is always strictly increasing and checkpoint ordering no longer depends on the `clockseq` value. `emptyCheckpoint()` also uses a non-negative `clockseq`.

- Updated dependencies [[`863b555`](https://github.com/langchain-ai/langgraphjs/commit/863b555346de02c2c0be290e877b7d260a3f8856), [`0125920`](https://github.com/langchain-ai/langgraphjs/commit/0125920a2c4a87dc1d66aaf541ea16146f8cf842)]:
  - @langchain/langgraph-sdk@1.9.11
  - @langchain/langgraph-checkpoint@1.0.4

## 1.3.2

### Patch Changes

- [#2415](https://github.com/langchain-ai/langgraphjs/pull/2415) [`9d3c9dd`](https://github.com/langchain-ai/langgraphjs/commit/9d3c9dd3182059f9eca9fd9b14d8f7466b4338c4) Thanks [@christian-bromann](https://github.com/christian-bromann)! - Move `@langchain/core` from a runtime dependency back to a required peer dependency so installing the SDK alone no longer pulls in `@langchain/core` (and `js-tiktoken`, etc.). Consumers that use streaming or message coercion must install `@langchain/core` explicitly or via `@langchain/langgraph`.

- Updated dependencies [[`9d3c9dd`](https://github.com/langchain-ai/langgraphjs/commit/9d3c9dd3182059f9eca9fd9b14d8f7466b4338c4)]:
  - @langchain/langgraph-sdk@1.9.4

## 1.3.1

### Patch Changes

- [#2339](https://github.com/langchain-ai/langgraphjs/pull/2339) [`2b88da4`](https://github.com/langchain-ai/langgraphjs/commit/2b88da497b2c6f8fbf8f4d901578a198824eb32f) Thanks [@vigneshpatel14](https://github.com/vigneshpatel14)! - fix(langgraph): surface structuredResponse parse failures in createReactAgent

- [#2406](https://github.com/langchain-ai/langgraphjs/pull/2406) [`e54ae90`](https://github.com/langchain-ai/langgraphjs/commit/e54ae901e119ccf81653b90d5a0db2485027a5a9) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(langgraph-core): keep tool results out of v3 message streams

- [#2376](https://github.com/langchain-ai/langgraphjs/pull/2376) [`4fd1e9f`](https://github.com/langchain-ai/langgraphjs/commit/4fd1e9f5720361a86a386a286ad8fcc824643280) Thanks [@hntrl](https://github.com/hntrl)! - fix(langgraph): prefer configurable assistant and graph IDs for runtime server info

  Update runtime `serverInfo` construction to read `assistant_id` and `graph_id` from
  `config.configurable` first, with fallback to `config.metadata` for compatibility.
  Also expands `execution_info` tests to cover configurable sourcing, precedence,
  and metadata fallback behavior.

- Updated dependencies [[`44746b1`](https://github.com/langchain-ai/langgraphjs/commit/44746b1a3b5b49737542b120b9e45d6f94181113), [`4cc6491`](https://github.com/langchain-ai/langgraphjs/commit/4cc6491844f21ed0fc737eaef8498133daa877f7), [`ae8af2d`](https://github.com/langchain-ai/langgraphjs/commit/ae8af2d75aef9a7bbd930d221d1ce03e7fbb90ad), [`01dd046`](https://github.com/langchain-ai/langgraphjs/commit/01dd0462ed300dee5a9a51f229e6c401315f070c), [`2ad1aa4`](https://github.com/langchain-ai/langgraphjs/commit/2ad1aa48c6a3f45340b4833e6de555fdc7348d15), [`75e651b`](https://github.com/langchain-ai/langgraphjs/commit/75e651b9cff1a1e39ad6513b8a5e9b565b9ad7fe), [`f1d651a`](https://github.com/langchain-ai/langgraphjs/commit/f1d651ae14ca178f4a915ac853ba9b439cd55ba3)]:
  - @langchain/langgraph-sdk@1.9.3

## 1.3.1-rc.0

### Patch Changes

- [#2376](https://github.com/langchain-ai/langgraphjs/pull/2376) [`4fd1e9f`](https://github.com/langchain-ai/langgraphjs/commit/4fd1e9f5720361a86a386a286ad8fcc824643280) Thanks [@hntrl](https://github.com/hntrl)! - fix(langgraph): prefer configurable assistant and graph IDs for runtime server info

  Update runtime `serverInfo` construction to read `assistant_id` and `graph_id` from
  `config.configurable` first, with fallback to `config.metadata` for compatibility.
  Also expands `execution_info` tests to cover configurable sourcing, precedence,
  and metadata fallback behavior.

- Updated dependencies [[`44746b1`](https://github.com/langchain-ai/langgraphjs/commit/44746b1a3b5b49737542b120b9e45d6f94181113), [`4cc6491`](https://github.com/langchain-ai/langgraphjs/commit/4cc6491844f21ed0fc737eaef8498133daa877f7), [`ae8af2d`](https://github.com/langchain-ai/langgraphjs/commit/ae8af2d75aef9a7bbd930d221d1ce03e7fbb90ad), [`2ad1aa4`](https://github.com/langchain-ai/langgraphjs/commit/2ad1aa48c6a3f45340b4833e6de555fdc7348d15), [`75e651b`](https://github.com/langchain-ai/langgraphjs/commit/75e651b9cff1a1e39ad6513b8a5e9b565b9ad7fe), [`f1d651a`](https://github.com/langchain-ai/langgraphjs/commit/f1d651ae14ca178f4a915ac853ba9b439cd55ba3)]:
  - @langchain/langgraph-sdk@1.9.3-rc.0

## 1.3.0

### Minor Changes

- [#2314](https://github.com/langchain-ai/langgraphjs/pull/2314) [`085a07f`](https://github.com/langchain-ai/langgraphjs/commit/085a07f569b6d7d79728eb7eb6eb3a0c67fcdefb) Thanks [@christian-bromann](https://github.com/christian-bromann)! - Add the in-process event streaming runtime behind `streamEvents`.

  LangGraph now exposes the core primitives for event-based streaming, including
  `StreamChannel`, `StreamMux`, `GraphRunStream`, `SubgraphRunStream`, native
  stream transformers, and protocol event conversion utilities. These APIs let
  graphs emit ordered protocol events, derive additional projections, expose
  custom stream channels, and bridge in-process runs to remote SDK clients.

  The runtime includes built-in transformers for messages, values, lifecycle
  events, and subgraph discovery. It also adds support for transformer
  registration during graph execution, forwarding remote `StreamChannel` output,
  subgraph-aware event routing, event log multiplexing, and checkpoint-aware
  values streams.

  This release also expands test coverage across Pregel streaming, event
  conversion, stream muxing, stream channels, run streams, lifecycle
  transformers, subgraph transformers, and type-level streaming behavior.

### Patch Changes

- Updated dependencies [[`085a07f`](https://github.com/langchain-ai/langgraphjs/commit/085a07f569b6d7d79728eb7eb6eb3a0c67fcdefb), [`085a07f`](https://github.com/langchain-ai/langgraphjs/commit/085a07f569b6d7d79728eb7eb6eb3a0c67fcdefb), [`d1e2fda`](https://github.com/langchain-ai/langgraphjs/commit/d1e2fda1b1165e122362780a62ab8d2ebff9f9b9)]:
  - @langchain/langgraph-checkpoint@1.0.2
  - @langchain/langgraph-sdk@1.9.0

## 1.2.9

### Patch Changes

- [#2315](https://github.com/langchain-ai/langgraphjs/pull/2315) [`9102d52`](https://github.com/langchain-ai/langgraphjs/commit/9102d526c858a4cdbe9b47dcdd062b93da93e49f) Thanks [@hntrl](https://github.com/hntrl)! - propagate tracer metadata defaults from configurable

- [#2311](https://github.com/langchain-ai/langgraphjs/pull/2311) [`b7c196b`](https://github.com/langchain-ai/langgraphjs/commit/b7c196b2142fb888dfcd9ceb1dfb4365d803c8b6) Thanks [@open-swe](https://github.com/apps/open-swe)! - fix: export missing types for typescript 6.0 declaration file compatibility

- Updated dependencies [[`458d66b`](https://github.com/langchain-ai/langgraphjs/commit/458d66bf665468854abb8133594d4d4f966054ed)]:
  - @langchain/langgraph-sdk@1.8.9

## 1.2.8

### Patch Changes

- [#2275](https://github.com/langchain-ai/langgraphjs/pull/2275) [`e42c2c8`](https://github.com/langchain-ai/langgraphjs/commit/e42c2c8836e0b7e36067fea6cc51842e1eb2c60f) Thanks [@open-swe](https://github.com/apps/open-swe)! - enhance runtime with executionInfo and serverInfo

## 1.2.7

### Patch Changes

- [#2281](https://github.com/langchain-ai/langgraphjs/pull/2281) [`2b62610`](https://github.com/langchain-ai/langgraphjs/commit/2b626107101bddb13cf662e1583ea1a828c6e0cd) Thanks [@christian-bromann](https://github.com/christian-bromann)! - feat(sdk): support for headless tools

## 1.2.6

### Patch Changes

- [#2241](https://github.com/langchain-ai/langgraphjs/pull/2241) [`6ee23e8`](https://github.com/langchain-ai/langgraphjs/commit/6ee23e819b5da43a5a0c62560f85a9037a427630) Thanks [@pawel-twardziak](https://github.com/pawel-twardziak)! - feat: add browser support for interrupt, writer, and other Node-only exports

  Export `interrupt`, `writer`, `pushMessage`, `getStore`, `getWriter`, `getConfig`, `getPreviousState`, `getCurrentTaskInput` from `web.ts` and add a `"browser"` condition to the `"."` package export so browser bundlers resolve to `web.js` instead of pulling in `node:async_hooks`.

- [#2245](https://github.com/langchain-ai/langgraphjs/pull/2245) [`77af976`](https://github.com/langchain-ai/langgraphjs/commit/77af97650c0f1671338911994c2e355b29489528) Thanks [@hntrl](https://github.com/hntrl)! - revert abort signal change that was causing problematic errors

- [#2242](https://github.com/langchain-ai/langgraphjs/pull/2242) [`bdcf290`](https://github.com/langchain-ai/langgraphjs/commit/bdcf290198ce5cea4367ee8c9f1cbbbcf14d05e4) Thanks [@hntrl](https://github.com/hntrl)! - clean up resolved checkpointer promises to reduce memory retention

- Updated dependencies [[`88726df`](https://github.com/langchain-ai/langgraphjs/commit/88726dfe222aed64e5cd5dfa6f77f886b5a0d205), [`7dfcbff`](https://github.com/langchain-ai/langgraphjs/commit/7dfcbffd4805b2b4cc41f07f30be57ed732786b4)]:
  - @langchain/langgraph-sdk@1.8.1

## 1.2.5

### Patch Changes

- [#2213](https://github.com/langchain-ai/langgraphjs/pull/2213) [`a09932a`](https://github.com/langchain-ai/langgraphjs/commit/a09932a203062d52e98e6dc5fd80ab572b123700) Thanks [@hntrl](https://github.com/hntrl)! - fix(core): prevent AbortSignal listener leak in stream() and streamEvents()

  `Pregel.stream()` and `streamEvents()` called `combineAbortSignals()` but discarded the `dispose` function, leaking one abort listener on the caller's signal per invocation. Over many invocations this caused unbounded memory growth as each leaked listener retained references to its associated graph execution state.

  - Use `AbortSignal.any()` on Node 20+ which handles listener lifecycle automatically via GC
  - Fall back to manual listener management on Node 18, with proper `dispose()` called when the stream completes or is cancelled

- [#2210](https://github.com/langchain-ai/langgraphjs/pull/2210) [`4d2e948`](https://github.com/langchain-ai/langgraphjs/commit/4d2e9483208e105b7c45ab1cbc8ac8d540fbb23d) Thanks [@jackjin1997](https://github.com/jackjin1997)! - Fix `AnyValue.update()` returning `false` instead of `true` when values are received, aligning with all other channel implementations.

- Updated dependencies [[`414a7ad`](https://github.com/langchain-ai/langgraphjs/commit/414a7adf908ba4f7ffef4985df3a95f14202591b)]:
  - @langchain/langgraph-sdk@1.8.0

## 1.2.4

### Patch Changes

- [`fe4dd5b`](https://github.com/langchain-ai/langgraphjs/commit/fe4dd5b85d285f78b6d499b1f1013927931ea634) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(sdk): fetch subagent history

- Updated dependencies [[`fe4dd5b`](https://github.com/langchain-ai/langgraphjs/commit/fe4dd5b85d285f78b6d499b1f1013927931ea634), [`fe4dd5b`](https://github.com/langchain-ai/langgraphjs/commit/fe4dd5b85d285f78b6d499b1f1013927931ea634), [`fe4dd5b`](https://github.com/langchain-ai/langgraphjs/commit/fe4dd5b85d285f78b6d499b1f1013927931ea634)]:
  - @langchain/langgraph-sdk@1.7.5

## 1.2.3

### Patch Changes

- [#2176](https://github.com/langchain-ai/langgraphjs/pull/2176) [`ad48dee`](https://github.com/langchain-ai/langgraphjs/commit/ad48dee9dcaf29c718c9f6b1c188756c14e85a0f) Thanks [@pawel-twardziak](https://github.com/pawel-twardziak)! - fix(state): merge jsonSchemaExtra in getInputJsonSchema()

- Updated dependencies [[`8fec72a`](https://github.com/langchain-ai/langgraphjs/commit/8fec72ae98b117b79048403d0f7ad75d653c090b), [`a9ff2ef`](https://github.com/langchain-ai/langgraphjs/commit/a9ff2efdf0a2b6ff0301eedfff541e125c1e6300), [`a24bb55`](https://github.com/langchain-ai/langgraphjs/commit/a24bb550fb81271c505b9cab0295d8e599aaeb79), [`b80076c`](https://github.com/langchain-ai/langgraphjs/commit/b80076c5a7fc1b6985abc1fd9c367438ba6ca968), [`b6cfe55`](https://github.com/langchain-ai/langgraphjs/commit/b6cfe555bfb498fe24fa85847f0fe5d1194dfa39)]:
  - @langchain/langgraph-sdk@1.7.3
  - @langchain/langgraph-checkpoint@1.0.1

## 1.2.2

### Patch Changes

- Updated dependencies [[`e051ef6`](https://github.com/langchain-ai/langgraphjs/commit/e051ef6aa8301f39badc9f496cbacef73bb4e2c4)]:
  - @langchain/langgraph-sdk@1.7.0

## 1.2.1

### Patch Changes

- [#2024](https://github.com/langchain-ai/langgraphjs/pull/2024) [`b1272bd`](https://github.com/langchain-ai/langgraphjs/commit/b1272bd43ab6fad2b162de13f62ceb1be234aa6f) Thanks [@hntrl](https://github.com/hntrl)! - fix: add explicit `: symbol` type annotations for cross-version compatibility

  TypeScript infers `unique symbol` type when Symbol.for() is used without an explicit type annotation, causing type incompatibility when multiple versions of the same package are present in a dependency tree. By adding explicit `: symbol` annotations, all declarations now use the general symbol type, making them compatible across versions while maintaining identical runtime behavior.

  Changes:

  - Added `: symbol` to `COMMAND_SYMBOL` (used on CommandInstance class)
  - Added `: symbol` to `REDUCED_VALUE_SYMBOL` (exported, used on ReducedValue class)
  - Added `: symbol` to `UNTRACKED_VALUE_SYMBOL` (exported, used on UntrackedValue class)
  - Fixed TypeScript indexing error by using `Record<symbol, unknown>` type assertion in ReducedValue.isInstance()

## 1.2.0

### Minor Changes

- [#2002](https://github.com/langchain-ai/langgraphjs/pull/2002) [`fce9d38`](https://github.com/langchain-ai/langgraphjs/commit/fce9d38267e7d99029646cfcf7abb78c7b937e34) Thanks [@hntrl](https://github.com/hntrl)! - feat(langgraph): add Overwrite class for bypassing channel reducers

  Adds an `Overwrite` class and `OverwriteValue` type that allow nodes to bypass reducers in `BinaryOperatorAggregate` channels, writing values directly instead of passing them through the reducer function. This is useful when a node needs to replace accumulated state rather than append to it.

  - New `Overwrite` class exported from `@langchain/langgraph`
  - `BinaryOperatorAggregate` channel detects `OverwriteValue` and sets the value directly
  - `Annotation`, `StateSchema`, and zod schema type mappings updated to include `OverwriteValue` in update types

### Patch Changes

- [#1992](https://github.com/langchain-ai/langgraphjs/pull/1992) [`937f780`](https://github.com/langchain-ai/langgraphjs/commit/937f78030f1360251361c6096bbd0ff287662a2b) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(core): don't trace channel read/writes

- [#1984](https://github.com/langchain-ai/langgraphjs/pull/1984) [`aa8e878`](https://github.com/langchain-ai/langgraphjs/commit/aa8e878e5b71128685ab7e7a79c96bd2519c0123) Thanks [@colifran](https://github.com/colifran)! - feat: add tools stream mode for tool lifecycle events

- Updated dependencies [[`aa8e878`](https://github.com/langchain-ai/langgraphjs/commit/aa8e878e5b71128685ab7e7a79c96bd2519c0123), [`1b088e5`](https://github.com/langchain-ai/langgraphjs/commit/1b088e578aaef7d231f37885b94bfd763f99a775)]:
  - @langchain/langgraph-sdk@1.6.5

## 1.1.5

### Patch Changes

- Updated dependencies [[`242cfbb`](https://github.com/langchain-ai/langgraphjs/commit/242cfbbb6ab375c91bd021f64ec652840af591a9)]:
  - @langchain/langgraph-sdk@2.0.0

## 1.1.4

### Patch Changes

- Updated dependencies [[`8d5c2d6`](https://github.com/langchain-ai/langgraphjs/commit/8d5c2d688d330012638d8f34ce20a454600ebc1b)]:
  - @langchain/langgraph-sdk@1.6.0

## 1.1.3

### Patch Changes

- [#1932](https://github.com/langchain-ai/langgraphjs/pull/1932) [`0cda1f3`](https://github.com/langchain-ai/langgraphjs/commit/0cda1f3b78a86e7809b7db15a7ff0ea00ee1ecd8) Thanks [@samecrowder](https://github.com/samecrowder)! - fix: preserve `langgraph_type` metadata for LangSmith Studio tab detection

  - **Zod v4 `.register()` fix**: The metadata registry now properly stores and retrieves `langgraph_type` metadata when using Zod v4's `.register()` method with `MessagesZodMeta`
  - **StateSchema fix**: `StateSchema.getJsonSchema()` now correctly includes `jsonSchemaExtra` (like `langgraph_type: "messages"`) even when the underlying schema (e.g., `z.custom()`) doesn't produce a JSON schema

## 1.1.2

### Patch Changes

- [#1914](https://github.com/langchain-ai/langgraphjs/pull/1914) [`e60ec1b`](https://github.com/langchain-ai/langgraphjs/commit/e60ec1be6efc3b7fd1bde907de3d1d08fa2a0262) Thanks [@hntrl](https://github.com/hntrl)! - fix ConditionalEdgeRouter type rejection

- [#1916](https://github.com/langchain-ai/langgraphjs/pull/1916) [`9f34c8c`](https://github.com/langchain-ai/langgraphjs/commit/9f34c8ce420f44c604f12468806be807f7b372c1) Thanks [@hntrl](https://github.com/hntrl)! - Add unified schema support for `StateGraph` constructor

  - Support mixing `AnnotationRoot`, Zod schemas, and `StateSchema` for state, input, and output definitions
  - Add `{ input, output }` only pattern where state is inferred from input schema
  - Add per-node input schema support via `addNode` options
  - Deprecate `stateSchema` property in favor of `state`
  - Simplify constructor overloads with unified `StateGraphInit` type

- [#1918](https://github.com/langchain-ai/langgraphjs/pull/1918) [`cc12263`](https://github.com/langchain-ai/langgraphjs/commit/cc12263ad26804ef53760cabf1bd2fda0be575d6) Thanks [@hntrl](https://github.com/hntrl)! - Add type bag pattern for `GraphNode` and `ConditionalEdgeRouter` type utilities.

  **New types:**

  - `GraphNodeTypes<InputSchema, OutputSchema, ContextSchema, Nodes>` - Type bag interface for GraphNode
  - `GraphNodeReturnValue<Update, Nodes>` - Return type helper for node functions
  - `ConditionalEdgeRouterTypes<InputSchema, ContextSchema, Nodes>` - Type bag interface for ConditionalEdgeRouter

  **Usage:**

  Both `GraphNode` and `ConditionalEdgeRouter` now support two patterns:

  1. **Single schema** (backward compatible):

     ```typescript
     const node: GraphNode<typeof AgentState, MyContext, "agent" | "tool"> = ...
     ```

  2. **Type bag pattern** (new):
     ```typescript
     const node: GraphNode<{
       InputSchema: typeof InputSchema;
       OutputSchema: typeof OutputSchema;
       ContextSchema: typeof ContextSchema;
       Nodes: "agent" | "tool";
     }> = (state, runtime) => {
       // state type inferred from InputSchema
       // return type validated against OutputSchema
       // runtime.configurable type inferred from ContextSchema
       return { answer: "response" };
     };
     ```

  The type bag pattern enables nodes that receive a subset of state fields and return different fields, with full type safety.

## 1.1.1

### Patch Changes

- [#1912](https://github.com/langchain-ai/langgraphjs/pull/1912) [`4b2e448`](https://github.com/langchain-ai/langgraphjs/commit/4b2e448ed7c05be3a5f2cb07b28f3fabe4079c01) Thanks [@hntrl](https://github.com/hntrl)! - fix StateSchema/ReducedValue type inference

- Updated dependencies [[`98c0f26`](https://github.com/langchain-ai/langgraphjs/commit/98c0f26f4cc2c246359914704278ff5e3ae46a01), [`a3669be`](https://github.com/langchain-ai/langgraphjs/commit/a3669be176c5bca4b5bbcc6a6245882a684fb12f)]:
  - @langchain/langgraph-sdk@1.5.5

## 1.1.0

### Minor Changes

- [#1852](https://github.com/langchain-ai/langgraphjs/pull/1852) [`2ea3128`](https://github.com/langchain-ai/langgraphjs/commit/2ea3128ac48e52c9a180a9eb9d978dd9067ac80e) Thanks [@hntrl](https://github.com/hntrl)! - feat: add type utilities for authoring graph nodes and conditional edges

  New exported type utilities for improved TypeScript ergonomics:

  - `ExtractStateType<Schema>` - Extract the State type from any supported schema (StateSchema, AnnotationRoot, or Zod object)
  - `ExtractUpdateType<Schema>` - Extract the Update type (partial state for node returns) from any supported schema
  - `GraphNode<Schema, Context?, Nodes?>` - Strongly-typed utility for defining graph node functions with full inference for state, runtime context, and optional type-safe routing via Command
  - `ConditionalEdgeRouter<Schema, Context?, Nodes?>` - Type for conditional edge routing functions passed to `addConditionalEdges`

  These utilities enable defining nodes outside the StateGraph builder while maintaining full type safety:

  ```typescript
  import {
    StateSchema,
    GraphNode,
    ConditionalEdgeRouter,
    END,
  } from "@langchain/langgraph";
  import { z } from "zod/v4";

  const AgentState = new StateSchema({
    messages: MessagesValue,
    step: z.number().default(0),
  });

  interface MyContext {
    userId: string;
  }

  // Fully typed node function
  const processNode: GraphNode<typeof AgentState> = (state, runtime) => {
    return { step: state.step + 1 };
  };

  // Type-safe routing with Command
  const routerNode: GraphNode<
    typeof AgentState,
    MyContext,
    "agent" | "tool"
  > = (state) => new Command({ goto: state.needsTool ? "tool" : "agent" });

  // Conditional edge router
  const router: ConditionalEdgeRouter<
    typeof AgentState,
    MyContext,
    "continue"
  > = (state) => (state.done ? END : "continue");
  ```

- [#1842](https://github.com/langchain-ai/langgraphjs/pull/1842) [`7ddf854`](https://github.com/langchain-ai/langgraphjs/commit/7ddf85468f01b8cfea62b1c513e04bd578580444) Thanks [@hntrl](https://github.com/hntrl)! - feat: `StateSchema`, `ReducedValue`, and `UntrackedValue`

  **StateSchema** provides a new API for defining graph state that works with any [Standard Schema](https://github.com/standard-schema/standard-schema)-compliant validation library (Zod, Valibot, ArkType, and others).

  ### Standard Schema support

  LangGraph now supports [Standard Schema](https://standardschema.dev/), an open specification implemented by Zod 4, Valibot, ArkType, and other schema libraries. This means you can use your preferred validation library without lock-in:

  ```typescript
  import { z } from "zod"; // or valibot, arktype, etc.
  import {
    StateSchema,
    ReducedValue,
    MessagesValue,
  } from "@langchain/langgraph";

  const AgentState = new StateSchema({
    messages: MessagesValue,
    currentStep: z.string(),
    count: z.number().default(0),
    history: new ReducedValue(
      z.array(z.string()).default(() => []),
      {
        inputSchema: z.string(),
        reducer: (current, next) => [...current, next],
      }
    ),
  });

  // Type-safe state and update types
  type State = typeof AgentState.State;
  type Update = typeof AgentState.Update;

  const graph = new StateGraph(AgentState)
    .addNode("agent", (state) => ({ count: state.count + 1 }))
    .addEdge(START, "agent")
    .addEdge("agent", END)
    .compile();
  ```

  ### New exports

  - **`StateSchema`** - Define state with any Standard Schema-compliant library
  - **`ReducedValue`** - Define fields with custom reducer functions for accumulating state
  - **`UntrackedValue`** - Define transient fields that are not persisted to checkpoints
  - **`MessagesValue`** - Pre-built message list channel with add/remove semantics

### Patch Changes

- [#1901](https://github.com/langchain-ai/langgraphjs/pull/1901) [`6d8f3ed`](https://github.com/langchain-ai/langgraphjs/commit/6d8f3ed4c879419d941a25ee48bed0d5545add4d) Thanks [@dqbd](https://github.com/dqbd)! - Perform reference equality check on reducers before throwing "Channel already exists with a different type" error

- Updated dependencies [[`5629d46`](https://github.com/langchain-ai/langgraphjs/commit/5629d46362509f506ab455389e600eff7d9b34bb), [`78743d6`](https://github.com/langchain-ai/langgraphjs/commit/78743d6bca96945d574713ffefe32b04a4c04d29)]:
  - @langchain/langgraph-sdk@1.5.4

## 1.0.15

### Patch Changes

- Updated dependencies [[`344b2d2`](https://github.com/langchain-ai/langgraphjs/commit/344b2d2c1a6dca43e9b01e436b00bca393bc9538), [`84a636e`](https://github.com/langchain-ai/langgraphjs/commit/84a636e52f7d3a4b97ae69d050efd9ca0224c6ca), [`2b9f3ee`](https://github.com/langchain-ai/langgraphjs/commit/2b9f3ee83d0b8ba023e7a52b938260af3f6433d4)]:
  - @langchain/langgraph-sdk@1.5.0

## 1.0.14

### Patch Changes

- [#1862](https://github.com/langchain-ai/langgraphjs/pull/1862) [`e7aeffe`](https://github.com/langchain-ai/langgraphjs/commit/e7aeffeb72aaccd8c94f8e78708f747ce21bf23c) Thanks [@dqbd](https://github.com/dqbd)! - retry release: improved Zod interop

- Updated dependencies [[`e7aeffe`](https://github.com/langchain-ai/langgraphjs/commit/e7aeffeb72aaccd8c94f8e78708f747ce21bf23c)]:
  - @langchain/langgraph-sdk@1.4.6

## 1.0.13

### Patch Changes

- [#1856](https://github.com/langchain-ai/langgraphjs/pull/1856) [`a9fa28b`](https://github.com/langchain-ai/langgraphjs/commit/a9fa28b6adad16050fcf5d5876a3924253664217) Thanks [@christian-bromann](https://github.com/christian-bromann)! - retry release: improved Zod interop

- Updated dependencies [[`a9fa28b`](https://github.com/langchain-ai/langgraphjs/commit/a9fa28b6adad16050fcf5d5876a3924253664217)]:
  - @langchain/langgraph-sdk@1.4.5

## 1.0.12

### Patch Changes

- [#1853](https://github.com/langchain-ai/langgraphjs/pull/1853) [`a84c1ff`](https://github.com/langchain-ai/langgraphjs/commit/a84c1ff18289653ff4715bd0db4ac3d06600556e) Thanks [@christian-bromann](https://github.com/christian-bromann)! - retry release: improved Zod interop

- Updated dependencies [[`a84c1ff`](https://github.com/langchain-ai/langgraphjs/commit/a84c1ff18289653ff4715bd0db4ac3d06600556e)]:
  - @langchain/langgraph-sdk@1.4.4

## 1.0.11

### Patch Changes

- [#1850](https://github.com/langchain-ai/langgraphjs/pull/1850) [`e9f7e8e`](https://github.com/langchain-ai/langgraphjs/commit/e9f7e8e9e6b8851cb7dd68e31d2f1867b62bd6bd) Thanks [@christian-bromann](https://github.com/christian-bromann)! - retry release: improved Zod interop

- Updated dependencies [[`e9f7e8e`](https://github.com/langchain-ai/langgraphjs/commit/e9f7e8e9e6b8851cb7dd68e31d2f1867b62bd6bd)]:
  - @langchain/langgraph-sdk@1.4.3

## 1.0.10

### Patch Changes

- 3ec85a4: retry release: improved Zod interop
- Updated dependencies [3ec85a4]
  - @langchain/langgraph-sdk@1.4.2

## 1.0.9

### Patch Changes

- 3613386: retry release: improved Zod interop
- Updated dependencies [3613386]
  - @langchain/langgraph-sdk@1.4.1

## 1.0.8

### Patch Changes

- 730dc7c: fix(core): improved Zod interop
- Updated dependencies [730dc7c]
- Updated dependencies [4ffdde9]
- Updated dependencies [730dc7c]
  - @langchain/langgraph-sdk@1.4.0

## 1.0.7

### Patch Changes

- f602df6: Adding support for resumableStreams on remote graphs.

## 1.0.6

### Patch Changes

- de1454a: undeprecate toolsCondition
- 2340a54: respect meta defaults in `LastValue`

## 1.0.5

### Patch Changes

- Updated dependencies [1497df9]
  - @langchain/langgraph-sdk@1.3.0

## 1.0.4

### Patch Changes

- Updated dependencies [379de5e]
- Updated dependencies [d08e484]
- Updated dependencies [d08e484]
  - @langchain/langgraph-sdk@1.2.0

## 1.0.3

### Patch Changes

- Updated dependencies [e19e76c]
- Updated dependencies [fa6c009]
- Updated dependencies [35e8fc7]
- Updated dependencies [b78a738]
  - @langchain/langgraph-sdk@1.1.0

## 1.0.2

### Patch Changes

- 4a6bde2: remove interrupt deprecations docs

## 1.0.1

### Patch Changes

- 4c4125c: undeprecate `ToolNode`

## 1.0.0

### Major Changes

- 1e1ecbb: Make Zod a peer dependency of @langchain/langgraph
- 1e1ecbb: This release updates the package for compatibility with LangGraph v1.0. See the [v1.0 release notes](https://docs.langchain.com/oss/javascript/releases/langgraph-v1) for details on what's new.

### Patch Changes

- 1e1ecbb: Fix type issue with defining `interrupt` and `writer` in StateGraph constructor when using Annotation.Root
- 1e1ecbb: Add `pushMessage` method for manually publishing to messages stream channel
- 1e1ecbb: chore(prebuilt): deprecate createReactAgent
- 1e1ecbb: Improve performance of scheduling tasks with large graphs
- 1e1ecbb: Improve graph execution performance by avoiding unnecessary cloning of checkpoints after every tick
- 1e1ecbb: fix(@langchain/langgraph): export missing `CommandParams` symbol
- 1e1ecbb: Add `stream.encoding` option to emit LangGraph API events as Server-Sent Events. This allows for sending events through the wire by piping the stream to a `Response` object.
- 1e1ecbb: fix(@langchain/langgraph): export missing `CommandInstance` symbol
- 1e1ecbb: Update troubleshooting link for common errors, add MISSING_CHECKPOINTER troubleshooting page
- 1e1ecbb: Fix `stateKey` property in `pushMessage` being ignored when RunnableConfig is automatically inherited
- 1e1ecbb: Improve tick performance by detecting interrupts faster within a tick.
- 1e1ecbb: Improve tick performance by calling `maxChannelMapVersion` only once
- 1e1ecbb: feat(langgraph): add `toLangGraphEventStream` method to stream events in LGP compatible format
- 1e1ecbb: fix(createReactAgent): update deprecation messages to contain reactAgent
- 1e1ecbb: `writer`, `interrupt` and `signal` is no longer an optional property of `Runtime`
- 1e1ecbb: Add support for defining multiple interrupts in StateGraph constructor. Interrupts from the map can be picked from the `Runtime` object, ensuring type-safety across multiple interrupts.
- 1e1ecbb: Channels are now part of the public API, allowing users to customise behaviour of checkpointing per channel (#976)
- 1e1ecbb: Allow defining types for interrupt and custom events upfront
- 1e1ecbb: Fix performance regression due to deferred nodes
- Updated dependencies [1e1ecbb]
  - @langchain/langgraph-checkpoint@1.0.0
  - @langchain/langgraph-sdk@1.0.0

## 1.0.0-alpha.5

### Patch Changes

- b6d6701: fix(@langchain/langgraph): export missing `CommandParams` symbol
- d5be09c: fix(@langchain/langgraph): export missing `CommandInstance` symbol

## 1.0.0-alpha.4

### Patch Changes

- c3f326d: Add support for defining multiple interrupts in StateGraph constructor. Interrupts from the map can be picked from the `Runtime` object, ensuring type-safety across multiple interrupts.

## 1.0.0-alpha.3

### Patch Changes

- 05619e2: Add `stream.encoding` option to emit LangGraph API events as Server-Sent Events. This allows for sending events through the wire by piping the stream to a `Response` object.
- 14cb042: Fix `stateKey` property in `pushMessage` being ignored when RunnableConfig is automatically inherited

## 1.0.0-alpha.2

### Patch Changes

- a5bcd74: Fix type issue with defining `interrupt` and `writer` in StateGraph constructor when using Annotation.Root
- 5184725: Add `pushMessage` method for manually publishing to messages stream channel

## 1.0.0-alpha.1

### Patch Changes

- a05436d: Improve performance of scheduling tasks with large graphs
- d35db59: Improve graph execution performance by avoiding unnecessary cloning of checkpoints after every tick
- 7e01d08: Update troubleshooting link for common errors, add MISSING_CHECKPOINTER troubleshooting page
- a527fc7: Improve tick performance by detecting interrupts faster within a tick.
- 27934c0: Improve tick performance by calling `maxChannelMapVersion` only once
- dc2e5f2: fix(createReactAgent): update deprecation messages to contain reactAgent
- e8f5084: `writer`, `interrupt` and `signal` is no longer an optional property of `Runtime`
- 20f1d64: Channels are now part of the public API, allowing users to customise behaviour of checkpointing per channel (#976)
- 2311efc: Allow defining types for interrupt and custom events upfront
- c6f75b6: Fix performance regression due to deferred nodes

## 1.0.0-alpha.0

### Major Changes

- 445c2ae: Make Zod a peer dependency of @langchain/langgraph

### Patch Changes

- 5f9b5a0: Deprecate createReactAgent in favour of `langchain` package.
- dcc117f: feat(langgraph): add `toLangGraphEventStream` method to stream events in LGP compatible format

## 0.4.9

### Patch Changes

- Updated dependencies [35a0f1c]
- Updated dependencies [35a0f1c]
- Updated dependencies [35a0f1c]
- Updated dependencies [35a0f1c]
  - @langchain/langgraph-sdk@0.1.0

## 0.4.8

### Patch Changes

- bb0df7c: Fix "This stream has already been locked for exclusive reading by another reader" error when using `web-streams-polyfill`

## 0.4.7

### Patch Changes

- 60e9258: fix(langgraph): task result from stream mode debug / tasks should match format from getStateHistory / getState
- 07a5b2f: fix(langgraph): avoid accepting incorrect keys in withLangGraph
- Updated dependencies [b5f14d0]
  - @langchain/langgraph-sdk@0.0.111

## 0.4.6

### Patch Changes

- 5f1db81: fix(langgraph): `withConfig` should accept `context`
- c53ca47: Avoid iterating on channels if no managed values are present
- a3707fb: fix(langgraph): allow `updateState` after resuming from an interrupt
- Updated dependencies [e8b4540]
- Updated dependencies [9c57526]
  - @langchain/langgraph-sdk@0.0.109

## 0.4.5

### Patch Changes

- d22113a: fix(pregel/utils): propagate abort reason in combineAbortSignals
- 2284045: fix(langgraph): send checkpoint namespace when yielding custom events in subgraphs
- 4774013: fix(langgraph): persist resume map values

## 0.4.4

### Patch Changes

- 8f4acc0: feat(langgraph): speed up prepareSingleTask by 20x
- 8152a15: Use return type of nodes for streamMode: updates types
- 4e854b2: fix(langgraph): set status for tool messages generated by ToolNode
- cb4b17a: feat(langgraph): use createReactAgent description for supervisor agent handoffs
- Updated dependencies [72386a4]
- Updated dependencies [3ee5c20]
  - @langchain/langgraph-sdk@0.0.107

## 0.4.3

### Patch Changes

- f69bf6d: feat(langgraph): createReactAgent v2: use Send for each of the tool calls
- 9940200: feat(langgraph): Allow partially applying tool calls via postModelHook
- e8c61bb: feat(langgraph): add dynamic model choice to createReactAgent

## 0.4.2

### Patch Changes

- c911c5f: fix(langgraph): handle empty messages

## 0.4.1

### Patch Changes

- f2cc704: fix(langgraph): RemotePregel serialization fix
- Updated dependencies [7054a6a]
  - @langchain/langgraph-sdk@0.0.105

## 0.4.0

### Minor Changes

- 5f7ee26: feat(langgraph): cleanup of interrupt interface
- 10432a4: chore(langgraph): remove SharedValue / managed values
- f1bcec7: chore(langgraph): introduce `context` field and `Runtime` type
- 14dd523: fix(langgraph): auto-inference of configurable fields
- fa78796: Add `durability` checkpointer mode
- 565f472: Mark StateGraph({ channel }) constructor deprecated

### Patch Changes

- Updated dependencies [ccbcbc1]
- Updated dependencies [10f292a]
- Updated dependencies [f1bcec7]
- Updated dependencies [3fd7f73]
- Updated dependencies [773ec0d]
  - @langchain/langgraph-checkpoint@0.1.0
  - @langchain/langgraph-sdk@0.0.103

## 0.3.12

### Patch Changes

- 034730f: fix(langgraph): add support for new interrupt ID

## 0.3.11

### Patch Changes

- a0efb98: Relax `when` type for `Interrupt`
- Updated dependencies [a0efb98]
  - @langchain/langgraph-sdk@0.0.100

## 0.3.10

### Patch Changes

- a12c1fb: fix(langgraph): stop suggesting public properties and methods of Command when calling invoke
- Updated dependencies [ee1defa]
  - @langchain/langgraph-sdk@0.0.98

## 0.3.9

### Patch Changes

- 430ae93: feat(langgraph): validate if messages present in user provided schema
- 4aed3f4: fix(langgraph): dispose unused combined signals
- 02f9e02: fix(langgraph): preModelHook `llmInputMessages` should not keep concatenating messages
- 6e616f5: fix(langgraph): respect strict option in responseFormat inside createReactAgent
- 6812b50: feat(langgraph): allow extending state with Zod schema
- 8166703: add UpdateType type utility for Zod, improve Zod 4 and Zod 4 mini support
- Updated dependencies [53b8c30]
  - @langchain/langgraph-sdk@0.0.96

## 0.3.8

### Patch Changes

- fix(langgraph): Ensure resuming only happens with matching run ids by @hinthornw in https://github.com/langchain-ai/langgraphjs/pull/1381

## 0.3.7

### Patch Changes

- fix(langgraph): Handle wrapped LLM models in createReactAgent (RunnableSequence, withConfig, ...etc) by @dqbd in https://github.com/langchain-ai/langgraphjs/pull/1369
- fix(langgraph): avoid calling \_emit for runs without metadata by @dqbd in https://github.com/langchain-ai/langgraphjs/pull/1340
- fix(langgraph): fail fast when interrupt is called without checkpointer by @dqbd in https://github.com/langchain-ai/langgraphjs/pull/1343
- fix(langgraph): handle wrapped LLM models in createReactAgent by @dqbd in https://github.com/langchain-ai/langgraphjs/pull/1369
