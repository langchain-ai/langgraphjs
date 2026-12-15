# `@langchain/langgraph-sdk`

The JavaScript / TypeScript SDK for talking to a LangGraph API server.
Use it to create and manage assistants, threads, runs, cron
schedules, and the KV store — and, most importantly, to **stream**
graph executions in real time.

📚 **[Full documentation](./docs/README.md)**

## Install

```bash
pnpm add @langchain/langgraph-sdk @langchain/core
# or: npm install @langchain/langgraph-sdk @langchain/core
# or: yarn add @langchain/langgraph-sdk @langchain/core
```

## Quick start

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

With no `apiUrl`, the SDK points at `http://localhost:2024` (the
default `langgraph dev` URL).

## What's in the SDK

| Sub-client          | Purpose                                            | Docs                                                         |
| ------------------- | -------------------------------------------------- | ------------------------------------------------------------ |
| `client.threads`    | Create threads, manage state, follow their runs.   | [Threads](./docs/threads.md)                                 |
| `client.assistants` | CRUD for assistants (schemas, graphs, versions).   | [Assistants](./docs/assistants.md)                           |
| `client.runs`       | Create, **stream**, join and cancel runs.          | [Runs](./docs/runs.md) · [Streaming](./docs/streaming.md)    |
| `client.crons`      | Schedule recurring runs.                           | [Crons](./docs/crons.md)                                     |
| `client.store`      | Namespaced KV + semantic store.                    | [Store](./docs/store.md)                                     |

### Streaming

`client.runs.stream(...)` starts a run and yields its events as they
happen, in the stream modes you pick (`values`, `updates`,
`messages-tuple`, `custom` and more). `client.runs.joinStream(...)`
joins a run that is already going, and `client.threads.joinStream(...)`
follows every run on a thread. See [Streaming](./docs/streaming.md).

> **Deprecated:** `client.threads.stream(...)` and the `ThreadStream`
> it returns are removed in the next major, with their transports, the
> `streamProtocol` option and the `@langchain/langgraph-sdk/stream`
> entry. See the [migration guide](https://docs.langchain.com/oss/javascript/migrate/event-streaming).

## Framework adapters

If you're building a UI with React, use
[`@langchain/react`](../sdk-react/docs/README.md), which wraps this SDK.

`@langchain/vue`, `@langchain/svelte` and `@langchain/angular` are no
longer maintained. Apps on them move to `client.runs.stream()`: see
[Stream from a deployment](https://docs.langchain.com/oss/javascript/migrate/event-streaming#stream-from-a-deployment).

Use the SDK directly when you need low-level control, run it from a
non-browser environment (Node.js server, edge workers, scripts), or
integrate into a framework that does not yet have a first-party
adapter.

## Architecture

The client code is organized into sub-client modules under
`src/client/`:

| Path                 | Module                                                    |
| -------------------- | --------------------------------------------------------- |
| `client/assistants/` | `AssistantsClient`                                        |
| `client/threads/`    | `ThreadsClient` (with the deprecated `stream(...)`)       |
| `client/runs/`       | `RunsClient` (streaming + CRUD)                           |
| `client/crons/`      | `CronsClient`                                             |
| `client/store/`      | `StoreClient`                                             |
| `client/stream/`     | `ThreadStream`, assemblers, transports (deprecated)       |
| `client/base.ts`     | `BaseClient`, shared config & helpers                     |
| `client/index.ts`    | Main `Client` class & re-exports                          |

## Change log

See [CHANGELOG.md](https://github.com/langchain-ai/langgraphjs/blob/main/libs/sdk/CHANGELOG.md).
