# `@langchain/langgraph-sdk`

The JavaScript / TypeScript SDK for talking to a LangGraph API server. Use
it to create and manage assistants, threads, runs, cron schedules, and the
KV store — and, most importantly, to **stream** graph executions in real
time.

If you're building a UI on top of LangGraph with React,
[`@langchain/react`](../../sdk-react/docs/use-stream.md) is a thin wrapper
around this SDK.

`@langchain/vue`, `@langchain/svelte` and `@langchain/angular` are no
longer maintained. Apps on them move to `client.runs.stream()`: see
[Stream from a deployment](https://docs.langchain.com/oss/javascript/migrate/event-streaming#stream-from-a-deployment).

Use the SDK directly when you need low-level control, run it from a
non-browser environment (Node.js server, edge workers, scripts), or
integrate into a framework that is not yet covered by a first-party
adapter.

## Table of contents

1. [Getting started](./getting-started.md) — install, create a `Client`,
   make your first request.
2. [Configuration](./configuration.md) — `apiUrl`, `apiKey`, headers,
   timeouts, retries, request hooks, and the deprecated `streamProtocol`
   flag.
3. [Streaming](./streaming.md): `client.runs.stream(...)`, stream
   modes, interrupts, and joining a run or a thread.
4. **Thread streams (deprecated)**: `client.threads.stream(...)` and the
   `ThreadStream` it returns are removed in the next major. See the
   [migration guide](https://docs.langchain.com/oss/javascript/migrate/event-streaming).
   - [Thread streams](./thread-stream.md): open a `ThreadStream`, start
     runs on it and close it.
   - [Messages & tokens](./streaming-messages.md) — stream text and
     reasoning deltas from chat models.
   - [Interrupts & human-in-the-loop](./streaming-interrupts.md) —
     pause, inspect, and resume runs.
   - [Subgraphs](./streaming-subgraphs.md) —
     observe nested work in fan-out graphs.
   - [Subagents](./streaming-subagents.md) —
     observe deepagents-specific `task`-tool workers.
   - [Custom transformers (extensions)](./streaming-extensions.md) —
     consume `custom:<name>` projections with end-to-end typing.
   - [Media blocks](./streaming-media.md) — audio, image, video, and
     file streams.
   - [Advanced: raw subscriptions](./streaming-advanced.md) —
     `subscribe()`, `onEvent()`, `state.*`, channel filters.
   - [Transports](./transports.md) — SSE, WebSocket, and custom
     `AgentServerAdapter`s.
5. **Sub-clients**
   - [Assistants](./assistants.md) — `client.assistants`.
   - [Threads](./threads.md) — `client.threads` (CRUD, state, history).
   - [Runs](./runs.md): `client.runs`.
   - [Cron jobs](./crons.md) — `client.crons`.
   - [KV store](./store.md) — `client.store`.

## Which API do I use for streaming?

- **Stream a run:** [`client.runs.stream(...)`](./streaming.md#stream-a-run)
- **Stream tokens:** `streamMode: "messages-tuple"`, see [Stream modes](./streaming.md#stream-modes)
- **Human-in-the-loop:** [`__interrupt__` and `command.resume`](./streaming.md#interrupts)
- **Subgraphs:** [`streamSubgraphs: true`](./streaming.md#subgraphs)
- **Join a run that is already going:** [`client.runs.joinStream(...)`](./streaming.md#join-a-run)
- **Follow every run on a thread:** [`client.threads.joinStream(...)`](./streaming.md#follow-a-thread)

## Quick peek

```ts
import { Client } from "@langchain/langgraph-sdk";

const client = new Client({ apiUrl: "http://localhost:2024" });
const thread = await client.threads.create();

const stream = client.runs.stream(thread.thread_id, "my-agent", {
  input: { messages: [{ role: "user", content: "hello" }] },
  streamMode: ["messages-tuple", "values"],
});

for await (const chunk of stream) {
  if (chunk.event === "messages") {
    const [message] = chunk.data;
    if (typeof message.content === "string") {
      process.stdout.write(message.content);
    }
  } else if (chunk.event === "values") {
    console.log("\nstate:", chunk.data);
  }
}
```

Continue with [Getting started](./getting-started.md).
