# Getting started

## Install

```bash
npm add @langchain/langgraph-sdk @langchain/core
# or
pnpm add @langchain/langgraph-sdk @langchain/core
# or
yarn add @langchain/langgraph-sdk @langchain/core
```

`@langchain/core` is a required peer dependency. Install it alongside
the SDK unless you already depend on `@langchain/langgraph` (which
peers the same package).

The SDK targets modern runtimes (Node ≥ 18, evergreen browsers, Deno,
Bun, Cloudflare Workers, Vercel Edge). No additional polyfills are
required in environments that ship `fetch`, `ReadableStream`, and
`AbortController`.

## Create a client

```ts
import { Client } from "@langchain/langgraph-sdk";

const client = new Client({
  apiUrl: "http://localhost:2024",
});
```

With zero arguments, the client defaults to `http://localhost:8123`
(the LangGraph dev server) and picks up an API key from the
`LANGGRAPH_API_KEY`, `LANGSMITH_API_KEY`, or `LANGCHAIN_API_KEY`
environment variables. See [Configuration](./configuration.md) for the
full option bag.

## Your first request

### Discover an assistant

A fresh LangGraph project auto-creates one assistant per graph
registered in `langgraph.json`. List them:

```ts
const assistants = await client.assistants.search({ limit: 10 });
const agent = assistants[0];
console.log(agent.assistant_id, agent.graph_id);
```

### Stream a run

Use `client.runs.stream(...)` to start a run and read its events as
they happen:

```ts
const thread = await client.threads.create();

const stream = client.runs.stream(thread.thread_id, agent.assistant_id, {
  input: { messages: [{ role: "user", content: "what's 42 * 17?" }] },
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

`streamMode` picks what the run streams: token chunks, state, node
updates, custom events and more. Everything is covered in detail in
[Streaming](./streaming.md).

### Call a non-streaming API

Every sub-client also exposes plain async methods for CRUD-style work:

```ts
const thread = await client.threads.create({ metadata: { topic: "math" } });
await client.threads.update(thread.thread_id, {
  metadata: { topic: "algebra" },
});
await client.store.putItem(["notes"], "first", {
  body: "thread opened",
});
```

See the sub-client guides under the [main index](./README.md#sub-clients).

## TypeScript support

Every response shape is fully typed. The `Client` constructor accepts
three type parameters for graph-specific state:

```ts
type State = { messages: BaseMessage[]; summary?: string };
type Update = Partial<State>;
type CustomEvent = { kind: "progress"; pct: number };

const client = new Client<State, Update, CustomEvent>({ apiUrl: "..." });

const state = await client.threads.getState<State>(threadId);
//    ^? ThreadState<State>
```

The same type parameters type the chunks `client.runs.stream(...)`
yields:

```ts
for await (const chunk of client.runs.stream(threadId, "agent", {
  input,
  streamMode: ["values", "custom"],
})) {
  if (chunk.event === "values") chunk.data;
  //                                  ^? State
  if (chunk.event === "custom") chunk.data;
  //                                  ^? CustomEvent
}
```

## What to read next

- [Configuration](./configuration.md) — tune `Client` for your
  environment.
- [Streaming](./streaming.md): `client.runs.stream(...)`, stream
  modes, interrupts, and joining a run or a thread.
- [Threads](./threads.md) — CRUD, state, history, checkpoints,
  pruning, and more.
