# `client.runs`

A run is one execution of an assistant, on a thread or without one.
`client.runs` creates runs, streams them, waits for them and cancels
them.

To stream a run as it happens, use `client.runs.stream(...)`, and to
join one that is already going, `client.runs.joinStream(...)`. See
[Streaming](./streaming.md).

## Without streaming

These methods trigger and manage runs without a live connection, for
webhooks, batch jobs and background workers.

### `create(threadId, assistantId, payload?)`

Enqueue a run without streaming. Returns a `Run` record.

```ts
const run = await client.runs.create(threadId, assistantId, {
  input: { messages: [...] },
  webhook: "https://example.com/hook",
  onRunCreated: ({ run_id, thread_id }) => console.log(run_id),
});
```

`threadId` can be `null` for stateless "one-off" runs.

### `createBatch(payloads, options?)`

Create many runs in one request:

```ts
await client.runs.createBatch([
  { assistantId: "agent", input: { ... } },
  { assistantId: "agent", input: { ... } },
]);
```

### `wait(threadId, assistantId, payload?)`

Create a run and block until it finishes. Returns the final state
values. Behaves like a POST + join:

```ts
const finalState = await client.runs.wait(threadId, assistantId, {
  input: { messages: [...] },
  raiseError: true,
});
```

Useful for scripts / one-shot invocations where you want the answer
but don't care about streaming.

### `list(threadId, options?)`

```ts
await client.runs.list(threadId, {
  limit: 20,
  offset: 0,
  status: "success",
  select: ["run_id", "status", "created_at"],
});
```

### `get(threadId, runId, options?)`

Fetch a run record.

### `cancel(threadId, runId, wait?, action?)`

```ts
await client.runs.cancel(threadId, runId, true, "interrupt");
await client.runs.cancel(threadId, runId, false, "rollback");
```

| `action`       | Effect                                                              |
| -------------- | ------------------------------------------------------------------- |
| `"interrupt"`  | Stop after the current super-step (default).                        |
| `"rollback"`   | Roll back to the last checkpoint and stop.                          |

### `cancelMany(options)`

Batch cancel:

```ts
await client.runs.cancelMany({
  threadId,
  status: "running",
  action: "interrupt",
});
```

### `join(threadId, runId, options?)`

Block (without streaming) until a specific run finishes; returns its
state values.

```ts
const state = await client.runs.join(threadId, runId, {
  cancelOnDisconnect: true,
});
```

### `delete(threadId, runId)`

Delete a run record.
