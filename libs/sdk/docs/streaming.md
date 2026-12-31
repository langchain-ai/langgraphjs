# Streaming

`client.runs.stream(...)` starts a run and yields its events as they
happen. To join a run that is already going, use
`client.runs.joinStream(...)`, and to follow every run on a thread,
`client.threads.joinStream(...)`.

> **Deprecated:** `client.threads.stream(...)` and the `ThreadStream`
> it returns are removed in the next major. Use the calls on this page
> instead, and see the
> [migration guide](https://docs.langchain.com/oss/javascript/migrate/event-streaming).
> [Thread streams](./thread-stream.md) documents them until then.

## Stream a run

```ts
import { Client } from "@langchain/langgraph-sdk";

const client = new Client({ apiUrl: "http://localhost:2024" });
const thread = await client.threads.create();

const stream = client.runs.stream(thread.thread_id, "my-agent", {
  input: { messages: [{ role: "user", content: "What is 42 * 17?" }] },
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

`client.runs.stream(threadId, assistantId, payload)` creates the run
and yields `{ id, event, data }` chunks until the run ends.
`assistantId` takes an assistant id or a graph name. Pass `null` as
`threadId` for a run without a thread.

The payload's main options:

| Option            | Description                                                           |
| ----------------- | --------------------------------------------------------------------- |
| `input`           | The graph's input.                                                    |
| `command`         | `{ resume, update, goto }`, for example to answer an interrupt.       |
| `streamMode`      | One [stream mode](#stream-modes) or a list of them.                   |
| `streamSubgraphs` | Also stream the events of subgraphs. See [Subgraphs](#subgraphs).     |
| `config`          | The run's config, such as `configurable` values.                      |
| `context`         | The run's context.                                                    |
| `metadata`        | Metadata stored on the run.                                           |
| `onRunCreated`    | Called with `{ run_id, thread_id }` once the server creates the run.  |
| `signal`          | An `AbortSignal` that stops reading the stream.                       |

`RunsStreamPayload` lists the rest, including the
[reconnect options](#reconnects).

## Stream modes

Each chunk's `event` names the stream mode it comes from, so a loop
can branch on it:

| `streamMode`       | `event`       | `data`                                                   |
| ------------------ | ------------- | -------------------------------------------------------- |
| `"values"`         | `values`      | The full state after each step.                          |
| `"updates"`        | `updates`     | What each node returned, keyed by node name.             |
| `"messages-tuple"` | `messages`    | `[message, metadata]` for each chunk an LLM streams.     |
| `"custom"`         | `custom`      | What the graph writes to its custom stream.              |
| `"events"`         | `events`      | LangChain callback events, such as `on_chat_model_end`.  |
| `"tasks"`          | `tasks`       | Each task as it starts and finishes.                     |
| `"checkpoints"`    | `checkpoints` | Each checkpoint as it is saved.                          |
| `"debug"`          | `debug`       | Detailed execution events.                               |

A stream can also carry `metadata` (first, with the run's `run_id`),
`error` and `end` events. A run that fails sends an `error` event,
and the loop then ends without throwing.

The `Client` type parameters type the `data` of `values`, `updates`
and `custom` chunks:

```ts
import { Client, type Message } from "@langchain/langgraph-sdk";

type State = { messages: Message[]; summary?: string };

const client = new Client<State>({ apiUrl: "http://localhost:2024" });

for await (const chunk of client.runs.stream(threadId, "my-agent", {
  input,
  streamMode: "values",
})) {
  if (chunk.event === "values") console.log(chunk.data.summary);
}
```

## Subgraphs

With `streamSubgraphs: true`, the events of subgraphs come through
too. Their `event` adds the subgraph's namespace after a `|`, such as
`values|researcher:3f2a…`, while the root graph's events keep the plain
name.

```ts
for await (const chunk of client.runs.stream(threadId, "my-agent", {
  input,
  streamMode: "updates",
  streamSubgraphs: true,
})) {
  const [mode, ...namespace] = chunk.event.split("|");
  console.log(mode, namespace.join("|") || "(root)", chunk.data);
}
```

## Interrupts

When a run stops at `interrupt()`, its `values` events carry the
interrupts under `__interrupt__`. Answer them with a new run on the
same thread that passes `command.resume`:

```ts
let interrupted = false;

for await (const chunk of client.runs.stream(threadId, "my-agent", {
  input,
  streamMode: "values",
})) {
  if (chunk.event === "values" && "__interrupt__" in chunk.data) {
    interrupted = true;
    console.log("waiting for:", chunk.data.__interrupt__);
  }
}

if (interrupted) {
  for await (const chunk of client.runs.stream(threadId, "my-agent", {
    command: { resume: "approved" },
    streamMode: "values",
  })) {
    console.log(chunk.event, chunk.data);
  }
}
```

`client.threads.getState(threadId)` also lists the interrupts a thread
waits on, under each task's `interrupts`.

## Join a run

`client.runs.joinStream(threadId, runId, options)` streams a run that
is already going, for example after a page reload. Pass the `id` of the
last chunk you read as `lastEventId` to pick up after it:

```ts
let runId: string | undefined;
let lastEventId: string | undefined;

for await (const chunk of client.runs.stream(threadId, "my-agent", {
  input,
  streamMode: "values",
  onRunCreated: ({ run_id }) => {
    runId = run_id;
  },
})) {
  lastEventId = chunk.id ?? lastEventId;
}

// Later, from another process or after a reload:
for await (const chunk of client.runs.joinStream(threadId, runId!, {
  lastEventId,
  streamMode: "values",
})) {
  console.log(chunk.event, chunk.data);
}
```

The server replays the events it kept after `lastEventId`, then the
rest of the run.

## Follow a thread

`client.threads.joinStream(threadId, options)` streams the runs on a
thread, including runs that other clients start:

```ts
for await (const chunk of client.threads.joinStream(threadId, {
  streamMode: ["run_modes", "lifecycle"],
})) {
  console.log(chunk.event, chunk.data);
}
```

| `streamMode`     | What it sends                                                     |
| ---------------- | ----------------------------------------------------------------- |
| `"run_modes"`    | Each run's events, in the stream modes the run was started with.  |
| `"lifecycle"`    | Only runs starting and ending.                                    |
| `"state_update"` | Updates to the thread's state.                                    |

## Reconnects

When a connection drops while the run is still going,
`client.runs.stream(...)` and `client.runs.joinStream(...)` reconnect
and resume after the last event they read. `runs.stream` can do that
when the server names the run's stream in its response, as the Agent
Server does, or when you pass `streamResumable: true`, which the
`langgraph dev` server needs.

| Option                 | Description                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------- |
| `maxReconnectAttempts` | Attempts in a row without an event before the stream throws. `0` turns reconnects off.            |
| `reconnectDelayMs`     | `(attempt) => ms`, the wait before each attempt. Defaults to exponential backoff with jitter.     |
| `onReconnect`          | Called before each attempt.                                                                       |
| `onConnected`          | Called each time a connection opens, with `kind: "initial"` or `kind: "reconnected"`.             |
| `streamIdleReconnect`  | Reconnects a stream that goes quiet: `"auto"` (default), a window in ms, or `0` to turn it off.   |

## Stop a stream

Abort the `signal` you passed to stop reading. Whether the run goes on
depends on the payload's `onDisconnect`: `"cancel"` cancels it when the
stream disconnects, and `"continue"` lets it finish.
`client.runs.cancel(threadId, runId)` cancels a run at any time.

## What to read next

- [Runs](./runs.md): create, wait for, join and cancel runs.
- [Threads](./threads.md): thread state, history and checkpoints.
- [Configuration](./configuration.md): `apiUrl`, keys, headers and
  retries.
