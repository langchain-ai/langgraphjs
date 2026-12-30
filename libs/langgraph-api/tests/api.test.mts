import type {
  BaseMessageFields,
  BaseMessageLike,
  MessageType,
} from "@langchain/core/messages";
import {
  Client,
  type MessagesTupleStreamEvent,
  type StreamMode,
} from "@langchain/langgraph-sdk";
import { RemoteGraph } from "@langchain/langgraph/remote";
import postgres from "postgres";
import {
  BASE_MESSAGE_REF,
  baseMessageDefinitions,
} from "./schema-expectations.mjs";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  assertEnded,
  findLast,
  gatherIterator,
  truncate,
} from "./utils.mjs";
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { connect } from "node:net";
import waitPort from "wait-port";

const API_URL = "http://localhost:2024";
const client = new Client<any>({ apiUrl: API_URL });
let server: ChildProcess | undefined;

// Passed to all invocation requests as the graph now requires this field to be present
// in `configurable` due to a new `SharedValue` field requiring it.
const globalConfig = { configurable: { user_id: "123" } };

// TODO: this is not exported anywhere in JS
// we should support only the flattened one
type BaseMessage = {
  type: MessageType | "user" | "assistant" | "placeholder";
} & BaseMessageFields;

interface AgentState {
  messages: Array<BaseMessage>;
}

const IS_MEMORY = true;

beforeAll(async () => {
  if (process.env.CI) {
    server = spawn(
      "tsx",
      ["./tests/utils.server.mts", "-c", "./graphs/langgraph.json"],
      {
        stdio: "overlapped",
        env: { ...process.env, PORT: "2024" },
        shell: true,
      }
    );

    server.stdout?.on("data", (data) => console.log(data.toString().trimEnd()));
    server.stderr?.on("data", (data) => console.log(data.toString().trimEnd()));

    await waitPort({ port: 2024, timeout: 30_000 });
  }

  await truncate(API_URL, "all");
}, 60_000);

afterAll(() => server?.kill("SIGTERM"));

describe("assistants", () => {
  it("create read update delete", async () => {
    const graphId = "agent";
    const config = { configurable: { model_name: "gpt" } };

    let res = await client.assistants.create({
      graphId,
      config,
      description: "foo",
    });
    expect(res).toMatchObject({
      graph_id: graphId,
      config,
      description: "foo",
    });

    const metadata = { name: "woof" };
    await client.assistants.update(res.assistant_id, {
      graphId,
      metadata,
      description: "bar",
    });

    res = await client.assistants.get(res.assistant_id);
    expect(res).toMatchObject({
      graph_id: graphId,
      config,
      metadata,
      description: "bar",
    });

    await client.assistants.delete(res.assistant_id);
    await expect(() => client.assistants.get(res.assistant_id)).rejects.toThrow(
      "HTTP 404: Assistant not found"
    );
  });

  it("delete assistant and threads", async () => {
    const graphId = "agent";
    const config = { configurable: { model_name: "gpt" } };

    const assistant = await client.assistants.create({
      graphId,
      config,
      description: "foo",
    });
    const assistantId = assistant.assistant_id;

    const metadata = { name: "test_thread", assistant_id: assistantId };
    const thread = await client.threads.create({ metadata });
    const threadId = thread.thread_id;

    await client.assistants.delete(assistantId, { deleteThreads: true });
    await expect(() => client.assistants.get(assistantId)).rejects.toThrow(
      "HTTP 404: Assistant not found"
    );
    await expect(() => client.threads.get(threadId)).rejects.toThrow(
      `HTTP 404: Thread with ID ${threadId} not found`
    );
  });

  it("schemas", { timeout: 30_000 }, async () => {
    const graphId = "agent";
    const config = { configurable: { model: "openai" } };

    let res = await client.assistants.create({ graphId, config });
    expect(res).toMatchObject({ graph_id: graphId, config });

    res = await client.assistants.get(res.assistant_id);
    expect(res).toMatchObject({ graph_id: graphId, config });

    const graph = await client.assistants.getGraph(res.assistant_id);
    expect(graph).toMatchObject({
      nodes: expect.arrayContaining([
        expect.objectContaining({ id: "__start__", type: "schema" }),
        expect.objectContaining({
          id: "agent",
          type: "runnable",
          data: expect.objectContaining({ name: "agent" }),
        }),
        expect.objectContaining({
          id: "tool",
          type: "runnable",
          data: expect.objectContaining({ name: "tool" }),
        }),
        expect.objectContaining({ id: "__end__", type: "schema" }),
      ]),
      edges: expect.arrayContaining([
        expect.objectContaining({ source: "__start__", target: "agent" }),
        expect.objectContaining({ source: "tool", target: "agent" }),
        expect.objectContaining({
          source: "agent",
          target: "tool",
          conditional: true,
        }),
        expect.objectContaining({ source: "agent", target: "__end__" }),
      ]),
    });

    const schemas = await client.assistants.getSchemas(res.assistant_id);
    expect(schemas.input_schema).not.toBe(null);
    expect(schemas.output_schema).not.toBe(null);
    expect(schemas.config_schema).toMatchObject({
      type: "object",
      properties: { model_name: { type: "string" } },
      $schema: "http://json-schema.org/draft-07/schema#",
    });

    expect(schemas.state_schema).toMatchObject({
      type: "object",
      properties: {
        messages: {
          type: "array",
          items: {
            $ref: BASE_MESSAGE_REF,
          },
        },
      },
      definitions: baseMessageDefinitions,
      $schema: "http://json-schema.org/draft-07/schema#",
    });

    await client.assistants.delete(res.assistant_id);
    await expect(() => client.assistants.get(res.assistant_id)).rejects.toThrow(
      "HTTP 404: Assistant not found"
    );
  });

  describe("schema extraction strategies", () => {
    it(
      "StateSchema extraction with jsonSchemaExtra",
      { timeout: 30_000 },
      async () => {
        const graphId = "state_schema_graph";

        const assistant = await client.assistants.create({ graphId });
        expect(assistant).toMatchObject({ graph_id: graphId });

        const schemas = await client.assistants.getSchemas(
          assistant.assistant_id
        );

        // StateSchema with MessagesValue should include jsonSchemaExtra
        expect(schemas.state_schema).toBeDefined();
        expect(schemas.state_schema).toMatchObject({
          type: "object",
          properties: expect.objectContaining({
            messages: expect.objectContaining({
              // MessagesValue has jsonSchemaExtra: { langgraph_type: "messages" }
              langgraph_type: "messages",
            }),
            count: expect.any(Object),
          }),
        });

        await client.assistants.delete(assistant.assistant_id);
      }
    );

    it(
      "Zod registry extraction with jsonSchemaExtra",
      { timeout: 30_000 },
      async () => {
        const graphId = "zod_registry_graph";

        const assistant = await client.assistants.create({ graphId });
        expect(assistant).toMatchObject({ graph_id: graphId });

        const schemas = await client.assistants.getSchemas(
          assistant.assistant_id
        );
        expect(schemas.state_schema).toBeDefined();

        // Zod with withLangGraph should include jsonSchemaExtra
        expect(schemas.state_schema).toMatchObject({
          type: "object",
          properties: expect.objectContaining({
            messages: expect.objectContaining({
              // withLangGraph has jsonSchemaExtra: { langgraph_type: "messages" }
              langgraph_type: "messages",
            }),
            count: expect.any(Object),
            status: expect.any(Object),
          }),
        });

        await client.assistants.delete(assistant.assistant_id);
      }
    );

    it(
      "Plain Zod extraction fallback (no jsonSchemaExtra)",
      { timeout: 30_000 },
      async () => {
        const graphId = "plain_zod_graph";

        const assistant = await client.assistants.create({ graphId });
        expect(assistant).toMatchObject({ graph_id: graphId });

        const schemas = await client.assistants.getSchemas(
          assistant.assistant_id
        );
        expect(schemas.state_schema).toBeDefined();

        // Plain Zod should extract schema but WITHOUT jsonSchemaExtra
        expect(schemas.state_schema).toMatchObject({
          type: "object",
          properties: expect.objectContaining({
            items: expect.any(Object),
            counter: expect.any(Object),
          }),
        });

        // Verify plain Zod does NOT have langgraph_type (no withLangGraph used)
        expect(schemas.state_schema?.properties?.items).not.toHaveProperty(
          "langgraph_type"
        );

        await client.assistants.delete(assistant.assistant_id);
      }
    );
  });

  it("list assistants", async () => {
    let search = await client.assistants.search();

    // Greater than or equal because the vitest retries can cause multiple assistants to be created
    expect(search.length).toBeGreaterThanOrEqual(1);

    const graphid = "agent";
    const create = await client.assistants.create({ graphId: "agent" });

    search = await client.assistants.search();
    expect(search.length).toBeGreaterThanOrEqual(2);

    search = await client.assistants.search({ graphId: graphid });
    expect(search.length).toBeGreaterThanOrEqual(2);
    expect(search.every((i) => i.graph_id === graphid)).toBe(true);

    search = await client.assistants.search({
      metadata: { created_by: "system" },
    });
    expect(search.length).toBeGreaterThanOrEqual(1);
    expect(search.every((i) => i.assistant_id !== create.assistant_id)).toBe(
      true
    );

    // search by name
    search = await client.assistants.search({ name: "SIMPLE_runtime" });
    expect(search.length).toEqual(1);
    expect(
      search[0].name.toLowerCase().includes("SIMPLE_runtime".toLowerCase())
    );

    search = await client.assistants.search({ name: "SIMPLE_" });
    expect(search.length).toEqual(1);
    expect(search[0].name.toLowerCase().includes("SIMPLE_".toLowerCase()));

    search = await client.assistants.search({ name: "_runtime" });
    expect(search.length).toEqual(1);
    expect(search[0].name.toLowerCase().includes("_runtime".toLowerCase()));

    search = await client.assistants.search({ name: "PLE_run" });
    expect(search.length).toEqual(1);
    expect(search[0].name.toLowerCase().includes("PLE_run".toLowerCase()));
  });

  it("count assistants", async () => {
    const count = await client.assistants.count();
    expect(count).toBeGreaterThanOrEqual(11);
  });

  it("get assistant versions", async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });

    // (1) initial version
    expect(
      await client.assistants.getVersions(assistant.assistant_id)
    ).toMatchObject([{ version: 1 }]);

    // (2) update and create a new version
    await client.assistants.update(assistant.assistant_id, {
      config: { configurable: { foo: "bar" } },
    });
    expect(
      await client.assistants.getVersions(assistant.assistant_id)
    ).toMatchObject([
      { version: 2, config: { configurable: { foo: "bar" } } },
      { version: 1 },
    ]);

    // Check if limit and offset works
    expect(
      await client.assistants.getVersions(assistant.assistant_id, {
        limit: 1,
      })
    ).toMatchObject([{ version: 2 }]);

    // descending order
    expect(
      await client.assistants.getVersions(assistant.assistant_id, {
        offset: 1,
      })
    ).toMatchObject([{ version: 1 }]);

    // (3) create a version with metadata
    await client.assistants.update(assistant.assistant_id, {
      metadata: { foo: "baz" },
    });

    expect(
      await client.assistants.getVersions(assistant.assistant_id, {
        metadata: { foo: "baz" },
      })
    ).toMatchObject([{ version: 3 }]);

    // (4) noop update
    await client.assistants.update(assistant.assistant_id, {});

    expect(
      await client.assistants.getVersions(assistant.assistant_id)
    ).toMatchObject([
      { version: 4 },
      { version: 3 },
      { version: 2 },
      { version: 1 },
    ]);

    await client.assistants.delete(assistant.assistant_id);
    await expect(
      client.assistants.getVersions(assistant.assistant_id)
    ).rejects.toThrow("HTTP 404");
  });

  it("set latest version", async () => {
    const created = await client.assistants.create({ graphId: "agent" });
    const updated = await client.assistants.update(created.assistant_id, {});
    expect(updated.version).toBe(2);

    const changed = await client.assistants.setLatest(created.assistant_id, 1);
    expect(changed.version).toBe(1);

    const updatedAgain = await client.assistants.update(
      created.assistant_id,
      {}
    );

    expect(updatedAgain.version).toBe(3);
    await expect(
      client.assistants.setLatest(created.assistant_id, 4)
    ).rejects.toThrow();
  });

  it("config from env", async () => {
    const search = await client.assistants.search({
      graphId: "agent",
      metadata: { created_by: "system" },
    });

    expect(search.length).toBe(1);
    expect(search[0].config).toMatchObject({
      configurable: { model_name: "openai" },
    });
  });

  it("assistant name", async () => {
    let search = await client.assistants.search({
      graphId: "agent",
      metadata: { created_by: "system" },
    });
    expect(search.length).toBe(1);
    expect(search[0].name).toBe("agent");

    // create a new assistant with a name
    const assistant = await client.assistants.create({
      graphId: "agent",
      name: "woof",
    });
    expect(assistant.name).toBe("woof");

    search = (
      await client.assistants.search({ graphId: "agent", limit: 100 })
    ).filter((i) => i.name === "woof");
    expect(search.length).toBe(1);
    expect(search[0].name).toBe("woof");
  });
});

describe("threads crud", () => {
  beforeEach(() => truncate(API_URL, { threads: true }));

  it("create, read, update, delete thread", async () => {
    const metadata = { name: "test_thread" };

    const threadOne = await client.threads.create({ metadata });
    expect(threadOne.metadata).toEqual(metadata);

    let get = await client.threads.get(threadOne.thread_id);
    expect(get.thread_id).toBe(threadOne.thread_id);
    expect(get.metadata).toEqual(metadata);

    await client.threads.update(threadOne.thread_id, {
      metadata: { modified: true },
    });

    get = await client.threads.get(threadOne.thread_id);
    expect(get.metadata).toEqual({ ...metadata, modified: true });

    const threadTwo = await client.threads.create({
      metadata: { name: "another_thread" },
    });
    let search = await client.threads.search();
    expect(search.length).toBe(2);
    expect(search[0].thread_id).toBe(threadTwo.thread_id);
    expect(search[1].thread_id).toBe(threadOne.thread_id);

    search = await client.threads.search({ metadata: { modified: true } });
    expect(search.length).toBe(1);
    expect(search[0].thread_id).toBe(threadOne.thread_id);

    await client.threads.delete(threadOne.thread_id);
    search = await client.threads.search();

    expect(search.length).toBe(1);
    expect(search[0].thread_id).toBe(threadTwo.thread_id);
  });

  it("list threads", async () => {
    let search = await client.threads.search();
    expect(search.length).toBe(0);

    // test adding a single thread w/o metadata
    const createThreadResponse = await client.threads.create();
    search = await client.threads.search();

    expect(search.length).toBe(1);
    expect(createThreadResponse.thread_id).toBe(search[0].thread_id);

    // test adding a thread w/ metadata
    const metadata = { name: "test_thread" };
    const create = await client.threads.create({ metadata });

    search = await client.threads.search();
    expect(search.length).toBe(2);
    expect(create.thread_id).toBe(search[0].thread_id);

    // test filtering on metadata
    search = await client.threads.search({ metadata });
    expect(search.length).toBe(1);
    expect(create.thread_id).toBe(search[0].thread_id);

    // test pagination
    search = await client.threads.search({ offset: 1, limit: 1 });
    expect(search.length).toBe(1);
    expect(createThreadResponse.thread_id).toBe(search[0].thread_id);

    // test sorting
    search = await client.threads.search({
      sortBy: "created_at",
      sortOrder: "asc",
    });
    expect(search.length).toBe(2);
    expect(search[0].thread_id).toBe(createThreadResponse.thread_id);
    expect(search[1].thread_id).toBe(create.thread_id);

    search = await client.threads.search({
      sortBy: "created_at",
      sortOrder: "desc",
    });
    expect(search.length).toBe(2);
    expect(search[0].thread_id).toBe(create.thread_id);
    expect(search[1].thread_id).toBe(createThreadResponse.thread_id);
  });

  it.concurrent("update state while run in flight", { retry: 0 }, async () => {
    const thread = await client.threads.create();
    const run = await client.runs.create(thread.thread_id, "agent_simple", {
      input: { messages: [{ role: "human", content: "foo" }] },
      // wide enough that update + cancel land before the run starts, even
      // when client-side dispatch is slow under the concurrent test load
      afterSeconds: 5,
    });

    // make sure that the run has been created
    await new Promise((resolve) => setTimeout(resolve, 500));

    // Attempt to update state while run is in flight - should fail
    await expect(() =>
      client.threads.updateState(thread.thread_id, {
        values: {
          messages: [
            { type: "ai", content: "One must imagine Sisyphus happy." },
          ],
        },
        asNode: "agent",
      })
    ).rejects.toThrow("HTTP 409");

    // Cancel the run
    await client.runs.cancel(thread.thread_id, run.run_id);

    // Verify Sisyphus is not in state
    const state = await client.threads.getState(thread.thread_id);
    expect(JSON.stringify(state)).not.toContain("Sisyphus");

    // Join the run and verify it was interrupted
    await client.runs.join(thread.thread_id, run.run_id);
    const runState = await client.runs.get(thread.thread_id, run.run_id);
    expect(runState.status).toBe("interrupted");

    // Verify thread is idle
    const threadState = await client.threads.get(thread.thread_id);
    expect(threadState.status).toBe("idle");

    // Now update state should work
    await client.threads.updateState(thread.thread_id, {
      values: {
        messages: [{ type: "ai", content: "One must imagine Sisyphus happy." }],
      },
      asNode: "agent",
    });

    // Verify Sisyphus is now in state
    const finalState = await client.threads.getState(thread.thread_id);
    expect(JSON.stringify(finalState)).toContain("Sisyphus");
  });
});

describe("threads copy", () => {
  it.concurrent("copy", async () => {
    const assistantId = "agent";
    const thread = await client.threads.create();
    const input = { messages: [{ type: "human", content: "foo" }] };
    await client.runs.wait(thread.thread_id, assistantId, {
      input,
      config: globalConfig,
    });

    const threadState = await client.threads.getState(thread.thread_id);

    const copiedThread = await client.threads.copy(thread.thread_id);
    const copiedThreadState = await client.threads.getState(
      copiedThread.thread_id
    );

    // check copied thread state matches expected output
    const expectedThreadState = {
      ...threadState,
      metadata: {
        ...threadState.metadata,
        thread_id: copiedThread.thread_id,
      },
      checkpoint: {
        ...threadState.checkpoint,
        thread_id: copiedThread.thread_id,
      },
      parent_checkpoint: {
        ...threadState.parent_checkpoint,
        thread_id: copiedThread.thread_id,
      },
    };

    expect(copiedThreadState).toEqual(expectedThreadState);

    if (IS_MEMORY) {
      // For in-memory connections, check the thread history
      const originalHistory = await client.threads.getHistory(thread.thread_id);
      const copiedHistory = await client.threads.getHistory(
        copiedThread.thread_id
      );

      expect(originalHistory.length).toBe(copiedHistory.length);
      for (let i = 0; i < originalHistory.length; i++) {
        const original = originalHistory[i];
        const copied = copiedHistory[i];

        expect(copied).toEqual({
          ...original,
          metadata: {
            ...original.metadata,
            thread_id: copiedThread.thread_id,
          },
          checkpoint: {
            ...original.checkpoint,
            thread_id: copiedThread.thread_id,
          },
          parent_checkpoint: original.parent_checkpoint
            ? {
              ...original.parent_checkpoint,
              thread_id: copiedThread.thread_id,
            }
            : null,
        });
      }
    } else {
      const sql = postgres(
        process.env.POSTGRES_URI ??
        "postgres://postgres:postgres@127.0.0.1:5433/postgres?sslmode=disable"
      );

      // check checkpoints in DB
      const existingCheckpoints = await sql`
        SELECT * FROM checkpoints WHERE thread_id = ${thread.thread_id}
      `;
      const copiedCheckpoints = await sql`
        SELECT * FROM checkpoints WHERE thread_id = ${copiedThread.thread_id}
      `;

      expect(existingCheckpoints.length).toBe(copiedCheckpoints.length);
      for (let i = 0; i < existingCheckpoints.length; i++) {
        const existing = existingCheckpoints[i];
        const copied = copiedCheckpoints[i];
        delete existing.thread_id;
        delete existing.metadata.thread_id;
        delete copied.thread_id;
        delete copied.metadata.thread_id;
        expect(existing).toEqual(copied);
      }

      // check checkpoint blobs in DB
      const existingCheckpointBlobs = await sql`
        SELECT * FROM checkpoint_blobs WHERE thread_id = ${thread.thread_id} ORDER BY channel, version
      `;
      const copiedCheckpointBlobs = await sql`
        SELECT * FROM checkpoint_blobs WHERE thread_id = ${copiedThread.thread_id} ORDER BY channel, version
      `;

      expect(existingCheckpointBlobs.length).toBe(copiedCheckpointBlobs.length);
      for (let i = 0; i < existingCheckpointBlobs.length; i++) {
        const existing = existingCheckpointBlobs[i];
        const copied = copiedCheckpointBlobs[i];
        delete existing.thread_id;
        delete copied.thread_id;
        expect(existing).toEqual(copied);
      }
    }
  });

  it.concurrent("copy runs", async () => {
    const assistantId = "agent";
    const thread = await client.threads.create();

    const input = { messages: [{ type: "human", content: "foo" }] };
    await client.runs.wait(thread.thread_id, assistantId, {
      input,
      config: globalConfig,
    });
    const originalThreadState = await client.threads.getState(thread.thread_id);

    const copiedThread = await client.threads.copy(thread.thread_id);
    const newInput = { messages: [{ type: "human", content: "bar" }] };
    await client.runs.wait(copiedThread.thread_id, assistantId, {
      input: newInput,
      config: globalConfig,
    });

    // test that copied thread has original as well as new values
    const copiedThreadState = await client.threads.getState<AgentState>(
      copiedThread.thread_id
    );

    const copiedThreadStateMessages = copiedThreadState.values.messages.map(
      (m) => m.content
    );
    expect(copiedThreadStateMessages).toEqual([
      // original messages
      "foo",
      "begin",
      "tool_call__begin",
      "end",
      // new messages
      "bar",
      "begin",
      "tool_call__begin",
      "end",
    ]);

    // test that the new run on the copied thread doesn't affect the original one
    const currentOriginalThreadState = await client.threads.getState(
      thread.thread_id
    );
    expect(currentOriginalThreadState).toEqual(originalThreadState);
  });

  it.concurrent("get thread history", async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    const thread = await client.threads.create();
    const input = { messages: [{ type: "human", content: "foo" }] };

    const emptyHistory = await client.threads.getHistory(thread.thread_id);
    expect(emptyHistory.length).toBe(0);

    await client.runs.wait(thread.thread_id, assistant.assistant_id, {
      input,
      config: globalConfig,
    });

    const history = await client.threads.getHistory<AgentState>(
      thread.thread_id
    );

    if (history.length !== 5) {
      console.dir(history, { depth: null });
    }
    expect(history.length).toBe(5);
    expect(history[0].values.messages.length).toBe(4);
    expect(history[0].next.length).toBe(0);
    expect(history.at(-1)?.next).toEqual(["__start__"]);

    const runMetadata = { run_metadata: "run_metadata" };
    const inputBar = { messages: [{ type: "human", content: "bar" }] };
    await client.runs.wait(thread.thread_id, assistant.assistant_id, {
      input: inputBar,
      metadata: runMetadata,
      config: globalConfig,
    });

    const fullHistory = await client.threads.getHistory<AgentState>(
      thread.thread_id
    );
    const filteredHistory = await client.threads.getHistory<AgentState>(
      thread.thread_id,
      { metadata: runMetadata }
    );

    expect(fullHistory.length).toBe(10);
    expect(fullHistory.at(-1)?.values.messages.length).toBe(0);

    expect(filteredHistory.length).toBe(5);
    expect(filteredHistory.at(-1)?.values.messages.length).toBe(4);
  });

  it.concurrent("history before a checkpoint config", async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    const thread = await client.threads.create();
    await client.runs.wait(thread.thread_id, assistant.assistant_id, {
      input: { messages: [{ type: "human", content: "foo" }] },
      config: globalConfig,
    });

    const history = await client.threads.getHistory(thread.thread_id);
    const page = await client.threads.getHistory(thread.thread_id, {
      before: {
        configurable: { checkpoint_id: history[1].checkpoint.checkpoint_id },
      },
    });

    expect(page.map((state) => state.checkpoint.checkpoint_id)).toEqual(
      history.slice(2).map((state) => state.checkpoint.checkpoint_id)
    );

    // Deprecated: a checkpoint ID string, until 2.0.0.
    const legacy = await fetch(
      `${API_URL}/threads/${thread.thread_id}/history`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ before: history[1].checkpoint.checkpoint_id }),
      }
    ).then((res) => res.json());
    expect(legacy).toEqual(page);
  });

  it.concurrent("history with select", async () => {
    const thread = await client.threads.create();
    await client.runs.wait(thread.thread_id, "agent", {
      input: { messages: [{ type: "human", content: "foo" }] },
      config: globalConfig,
    });

    const history = await client.threads.getHistory<AgentState>(
      thread.thread_id,
      { select: ["values.messages", "tasks"] }
    );

    expect(history).toHaveLength(5);
    for (const state of history) {
      expect(Object.keys(state).sort()).toEqual(["tasks", "values"]);
      expect(Object.keys(state.values)).toEqual(["messages"]);
    }
    expect(history[0].values.messages).toHaveLength(4);

    const query = "select=values.messages&select=tasks";
    const getHistory = await fetch(
      `${API_URL}/threads/${thread.thread_id}/history?${query}`
    ).then((res) => res.json());
    expect(getHistory).toEqual(history);

    const full = await client.threads.getHistory<AgentState>(thread.thread_id);
    expect(Object.keys(full[0].values).length).toBeGreaterThan(1);

    // An empty select returns full entries.
    expect(
      await client.threads.getHistory(thread.thread_id, { select: [] })
    ).toEqual(full);

    // `values` keeps every key, even next to `values.<key>`.
    const allValues = await client.threads.getHistory(thread.thread_id, {
      select: ["values", "values.messages"],
    });
    expect(allValues).toEqual(full.map(({ values }) => ({ values })));

    // A key the state doesn't have is left out.
    const missing = await client.threads.getHistory(thread.thread_id, {
      select: ["values.missing"],
    });
    expect(missing).toEqual(full.map(() => ({ values: {} })));

    // GET with a single field.
    const single = await fetch(
      `${API_URL}/threads/${thread.thread_id}/history?select=next`
    ).then((res) => res.json());
    expect(single).toEqual(full.map(({ next }) => ({ next })));
  });

  it.concurrent("history with select when values aren't an object", async () => {
    const thread = await client.threads.create();
    await gatherIterator(
      client.runs.stream(thread.thread_id, "functional", { input: "foo" })
    );

    const history = await client.threads.getHistory(thread.thread_id, {
      select: ["values.messages", "next"],
    });

    expect(history.length).toBeGreaterThan(0);
    for (const state of history) expect(Object.keys(state)).toEqual(["next"]);
  });

  it.concurrent("history rejects an invalid select field", async () => {
    for (const field of ["files", "values.", "values.a.b"]) {
      await expect(
        client.threads.getHistory(randomUUID(), { select: [field as never] })
      ).rejects.toThrow("HTTP 400");
    }
  });

  it.concurrent("state with select", async () => {
    const thread = await client.threads.create();
    await client.runs.wait(thread.thread_id, "agent", {
      input: { messages: [{ type: "human", content: "foo" }] },
      config: globalConfig,
    });

    const full = await client.threads.getState<AgentState>(thread.thread_id);
    expect(Object.keys(full.values).length).toBeGreaterThan(1);

    // Latest state (GET /threads/:thread_id/state)
    const latest = await client.threads.getState<AgentState>(
      thread.thread_id,
      undefined,
      { select: ["values.messages", "next"] }
    );
    expect(latest).toEqual({
      values: { messages: full.values.messages },
      next: full.next,
    });

    // State at a checkpoint (POST /threads/:thread_id/state/checkpoint)
    const atCheckpoint = await client.threads.getState<AgentState>(
      thread.thread_id,
      full.checkpoint,
      { select: ["checkpoint"] }
    );
    expect(atCheckpoint).toEqual({ checkpoint: full.checkpoint });

    // State at a checkpoint ID (GET /threads/:thread_id/state/:checkpoint_id)
    const atCheckpointId = await client.threads.getState<AgentState>(
      thread.thread_id,
      full.checkpoint.checkpoint_id!,
      { select: ["values.messages"] }
    );
    expect(atCheckpointId).toEqual({
      values: { messages: full.values.messages },
    });

    // An empty select returns the full state.
    expect(
      await client.threads.getState(thread.thread_id, undefined, {
        select: [],
      })
    ).toEqual(full);
  });

  it.concurrent("state rejects an invalid select field", async () => {
    const thread = await client.threads.create();
    for (const field of ["files", "values.", "values.a.b"]) {
      await expect(
        client.threads.getState(thread.thread_id, undefined, {
          select: [field as never],
        })
      ).rejects.toThrow("HTTP 400");
    }
  });

  it.concurrent("copy update", async () => {
    const assistantId = "agent";
    const thread = await client.threads.create();
    const input = {
      messages: [{ type: "human", content: "foo", id: "initial-message" }],
    };
    await client.runs.wait(thread.thread_id, assistantId, {
      input,
      config: globalConfig,
    });

    const originalState = await client.threads.getState(thread.thread_id);
    const copyThread = await client.threads.copy(thread.thread_id);

    // update state on a copied thread
    const update = { type: "human", content: "bar", id: "initial-message" };
    await client.threads.updateState(copyThread.thread_id, {
      values: { messages: [update] },
    });

    const copiedThreadState = await client.threads.getState<AgentState>(
      copyThread.thread_id
    );
    expect(copiedThreadState.values.messages[0].content).toBe("bar");

    // test that updating the copied thread doesn't affect the original one
    const currentOriginalThreadState = await client.threads.getState(
      thread.thread_id
    );
    expect(currentOriginalThreadState).toEqual(originalState);
  });
});

describe("thread stream", () => {
  type ThreadStreamEvent = {
    id?: string;
    event: string;
    data: { run_id?: string; status?: string } & Record<string, unknown>;
  };

  const openThreadStream = (
    threadId: string,
    options: { query?: string; lastEventId?: string } = {}
  ) =>
    fetch(
      `${API_URL}/threads/${threadId}/stream${options.query ? `?${options.query}` : ""}`,
      {
        headers:
          options.lastEventId != null
            ? { "Last-Event-ID": options.lastEventId }
            : {},
      }
    );

  async function* readEvents(
    response: Response
  ): AsyncGenerator<ThreadStreamEvent> {
    expect(response.status).toBe(200);
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of response.body!) {
      buffer += decoder.decode(chunk, { stream: true });
      for (let end = buffer.indexOf("\n\n"); end !== -1; ) {
        const fields = Object.fromEntries(
          buffer
            .slice(0, end)
            .split("\n")
            .map((line) => [
              line.slice(0, line.indexOf(":")),
              line.slice(line.indexOf(":") + 2),
            ])
        );
        buffer = buffer.slice(end + 2);
        end = buffer.indexOf("\n\n");
        yield {
          id: fields.id,
          event: fields.event,
          data: JSON.parse(fields.data),
        };
      }
    }
  }

  const untilRunDone = async (response: Response, runId: string) => {
    const events: ThreadStreamEvent[] = [];
    for await (const event of readEvents(response)) {
      events.push(event);
      if (event.data.status === "run_done" && event.data.run_id === runId) {
        return events;
      }
    }
    return events;
  };

  const withoutIds = (events: ThreadStreamEvent[]) =>
    events.map(({ event, data }) => ({ event, data }));

  const input = { messages: [{ type: "human", content: "foo" }] };

  it.concurrent.for([
    "stream_mode=lifecycle",
    "stream_modes=lifecycle",
    `stream_mode=${encodeURIComponent('["lifecycle"]')}`,
  ])(
    "%s gets a run another client starts, then run_done once the run and the thread show it ended",
    async (query) => {
      const thread = await client.threads.create();
      const stream = await openThreadStream(thread.thread_id, { query });
      const run = await client.runs.create(thread.thread_id, "agent", {
        input,
        config: globalConfig,
      });

      const events: ThreadStreamEvent[] = [];
      for await (const event of readEvents(stream)) {
        events.push(event);
        if (event.data.status === "run_done") {
          const [ran, threadNow] = await Promise.all([
            client.runs.get(thread.thread_id, run.run_id),
            client.threads.get(thread.thread_id),
          ]);
          expect([ran.status, threadNow.status]).toEqual(["success", "idle"]);
          break;
        }
      }
      expect(withoutIds(events)).toEqual([
        { event: "metadata", data: { run_id: run.run_id, attempt: 1 } },
        { event: "metadata", data: { run_id: run.run_id, status: "run_done" } },
      ]);
    }
  );

  it.concurrent("lifecycle gets the interrupts a resume by id answers", async () => {
    const thread = await client.threads.create();
    const context = { tenant: "t", interrupt: true };
    const first = await client.runs.wait(thread.thread_id, "factory_context", {
      input: {},
      context,
    });
    const [{ id }] = first.__interrupt__;
    const stream = await openThreadStream(thread.thread_id, {
      query: "stream_mode=lifecycle",
    });

    const run = await client.runs.create(thread.thread_id, "factory_context", {
      command: { resume: { [id]: "continue" } },
      context,
    });

    expect(withoutIds(await untilRunDone(stream, run.run_id))).toEqual([
      { event: "metadata", data: { run_id: run.run_id, attempt: 1 } },
      { event: "interrupts", data: { run_id: run.run_id, answered: [id] } },
      { event: "metadata", data: { run_id: run.run_id, status: "run_done" } },
    ]);
  });

  it.concurrent.for(["", "stream_mode=run_modes"])(
    "with %j streams every event of a thread's runs in order with rising ids",
    async (query) => {
      const thread = await client.threads.create();
      const stream = await openThreadStream(thread.thread_id, { query });
      const runs = [];
      for (let i = 0; i < 2; i += 1) {
        const run = await client.runs.create(thread.thread_id, "agent", {
          input,
          config: globalConfig,
          streamMode: ["values", "updates"],
        });
        await client.runs.join(thread.thread_id, run.run_id);
        runs.push(run);
      }

      const events = await untilRunDone(stream, runs[1].run_id);
      const expected = [];
      for (const run of runs) {
        const runEvents = await gatherIterator(
          client.runs.joinStream(thread.thread_id, run.run_id, {
            lastEventId: "-1",
          })
        );
        expected.push(
          ...withoutIds(runEvents.filter(({ event }) => event !== "end")),
          {
            event: "metadata",
            data: { run_id: run.run_id, status: "run_done" },
          }
        );
      }
      expect(withoutIds(events)).toEqual(expected);
      const ids = events.map(({ id }) => Number(id));
      expect(ids, "rising ids").toEqual([...ids].sort((a, b) => a - b));
      expect(new Set(ids).size, "distinct ids").toBe(ids.length);

      const firstRunDone = expected.findIndex(
        ({ data }) => data.status === "run_done"
      );
      const resumed = await openThreadStream(thread.thread_id, {
        query,
        lastEventId: events[firstRunDone].id,
      });
      expect(
        await untilRunDone(resumed, runs[1].run_id),
        "resumed after the first run's run_done"
      ).toEqual(events.slice(firstRunDone + 1));
    }
  );

  it.concurrent("a v3 protocol run's events and its run_done reach the thread stream", async () => {
    const thread = await client.threads.create();
    const stream = await openThreadStream(thread.thread_id);
    const response = await fetch(
      `${API_URL}/threads/${thread.thread_id}/commands`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: 1,
          method: "run.start",
          params: { assistant_id: "agent", input, config: globalConfig },
        }),
      }
    );
    const { result } = await response.json();

    const events = withoutIds(await untilRunDone(stream, result.run_id));
    expect(events.at(0)).toEqual({
      event: "metadata",
      data: { run_id: result.run_id, attempt: 1 },
    });
    expect(events.length, "the run's own events").toBeGreaterThan(2);
    expect(events.at(-1)).toEqual({
      event: "metadata",
      data: { run_id: result.run_id, status: "run_done" },
    });
  });

  it.concurrent("waits on a thread with no events yet, even one that doesn't exist", async () => {
    const threadId = randomUUID();
    const stream = await openThreadStream(threadId, {
      query: "stream_mode=lifecycle",
    });
    await client.threads.create({ threadId });
    const run = await client.runs.create(threadId, "agent", {
      input,
      config: globalConfig,
    });

    expect(withoutIds(await untilRunDone(stream, run.run_id))).toEqual([
      { event: "metadata", data: { run_id: run.run_id, attempt: 1 } },
      { event: "metadata", data: { run_id: run.run_id, status: "run_done" } },
    ]);
  });

  it.concurrent("sends a Location that reconnects to the same stream", async () => {
    const threadId = randomUUID();
    const query = "stream_mode=lifecycle&stream_modes=lifecycle";
    const stream = await openThreadStream(threadId, { query });
    await stream.body?.cancel();

    expect(stream.headers.get("Location")).toBe(
      `/threads/${threadId}/stream?${query}`
    );
  });

  it.concurrent.for<[string, string, string | undefined]>([
    ["a thread id that isn't a UUID", "/threads/abc/stream", undefined],
    [
      "an unknown mode",
      `/threads/${randomUUID()}/stream?stream_mode=values`,
      undefined,
    ],
    [
      "state_update",
      `/threads/${randomUUID()}/stream?stream_mode=state_update`,
      undefined,
    ],
    [
      "state_update in stream_modes",
      `/threads/${randomUUID()}/stream?stream_modes=lifecycle,state_update`,
      undefined,
    ],
    [
      "a Last-Event-ID that isn't an integer",
      `/threads/${randomUUID()}/stream`,
      "abc",
    ],
    ["a fractional Last-Event-ID", `/threads/${randomUUID()}/stream`, "1.5"],
  ])("rejects %s with a 400", async ([, path, lastEventId]) => {
    const response = await fetch(`${API_URL}${path}`, {
      headers: lastEventId != null ? { "Last-Event-ID": lastEventId } : {},
    });
    await response.body?.cancel();
    expect(response.status).toBe(400);
  });
});

describe("runs", () => {
  beforeAll(async () => truncate(API_URL, { store: true, threads: true }));

  it.concurrent("list runs", async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    const thread = await client.threads.create();
    await client.runs.wait(thread.thread_id, assistant.assistant_id, {
      input: { messages: [{ type: "human", content: "foo" }] },
      config: globalConfig,
    });

    const pendingRun = await client.runs.create(
      thread.thread_id,
      assistant.assistant_id,
      {
        input: { messages: [{ type: "human", content: "bar" }] },
        config: globalConfig,
        afterSeconds: 10,
      }
    );

    let runs = await client.runs.list(thread.thread_id);
    expect(runs.length).toBe(2);

    runs = await client.runs.list(thread.thread_id, { status: "pending" });
    expect(runs.length).toBe(1);

    await client.runs.cancel(thread.thread_id, pendingRun.run_id);

    runs = await client.runs.list(thread.thread_id, { status: "interrupted" });
    expect(runs.length).toBe(1);
  });

  it.concurrent("stream values", async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    const thread = await client.threads.create();
    const input = {
      messages: [{ type: "human", content: "foo", id: "initial-message" }],
    };
    const stream = client.runs.stream(
      thread.thread_id,
      assistant.assistant_id,
      { input, streamMode: "values", config: globalConfig }
    );

    let runId: string | null = null;
    let previousMessageIds = [];
    const seenEventTypes = new Set();

    let chunk: any;
    for await (chunk of stream) {
      seenEventTypes.add(chunk.event);

      if (chunk.event === "metadata") {
        runId = chunk.data.run_id;
      }

      if (chunk.event === "values") {
        const messageIds = chunk.data.messages.map(
          (message: { id: string }) => message.id
        );
        expect(messageIds.slice(0, -1)).toEqual(previousMessageIds);
        previousMessageIds = messageIds;
      }
    }

    expect(chunk).toMatchObject({ event: "end", data: { status: "success" } });
    expect(seenEventTypes).toEqual(new Set(["metadata", "values", "end"]));

    expect(runId).not.toBeNull();
    const run = await client.runs.get(thread.thread_id, runId as string);
    expect(run.status).toBe("success");

    if (IS_MEMORY) {
      const runCheckpoints = await client.threads.getHistory(thread.thread_id);
      expect(runCheckpoints.length).toBeGreaterThan(1);
    } else {
      const sql = postgres(
        process.env.POSTGRES_URI ??
        "postgres://postgres:postgres@127.0.0.1:5433/postgres?sslmode=disable"
      );

      let cur = await sql`SELECT * FROM checkpoints WHERE run_id is null`;

      expect(cur).toHaveLength(0);

      cur = await sql`SELECT * FROM checkpoints WHERE run_id = ${run.run_id}`;
      expect(cur.length).toBeGreaterThan(1);
    }
  });

  it.concurrent("wait error", async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    const thread = await client.threads.create();
    const input = {
      messages: [{ type: "human", content: "foo", id: "initial-message" }],
    };

    await expect(
      client.runs.wait(thread.thread_id, assistant.assistant_id, {
        input,
        config: { ...globalConfig, recursion_limit: 1 },
      })
    ).rejects.toThrowError(/GraphRecursionError/);
    const threadUpdated = await client.threads.get(thread.thread_id);
    expect(threadUpdated.status).toBe("error");
  });

  it.concurrent("wait", async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    const thread = await client.threads.create();
    const input = {
      messages: [{ type: "human", content: "foo", id: "initial-message" }],
    };
    const values = await client.runs.wait(
      thread.thread_id,
      assistant.assistant_id,
      { input, config: globalConfig }
    );

    expect(Array.isArray((values as any).messages)).toBe(true);
    const threadUpdated = await client.threads.get(thread.thread_id);
    expect(threadUpdated.status).toBe("idle");
  });

  it.concurrent("stream updates", async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    const thread = await client.threads.create();
    const input = {
      messages: [{ type: "human", content: "foo", id: "initial-message" }],
    };
    const stream = client.runs.stream(
      thread.thread_id,
      assistant.assistant_id,
      { input, streamMode: "updates", config: globalConfig }
    );

    let runId: string | null = null;
    const seenEventTypes = new Set();
    const seenNodes: string[] = [];

    let chunk: any;
    for await (chunk of stream) {
      seenEventTypes.add(chunk.event);

      if (chunk.event === "metadata") {
        runId = chunk.data.run_id;
      }

      if (chunk.event === "updates") {
        const node = Object.keys(chunk.data)[0];
        seenNodes.push(node);
      }
    }

    expect(seenNodes).toEqual(["agent", "tool", "agent"]);

    expect(chunk).toMatchObject({ event: "end", data: { status: "success" } });
    expect(seenEventTypes).toEqual(new Set(["metadata", "updates", "end"]));

    expect(runId).not.toBeNull();
    const run = await client.runs.get(thread.thread_id, runId as string);
    expect(run.status).toBe("success");
  });

  it.concurrent("stream events", async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    const thread = await client.threads.create();
    const input = {
      messages: [{ type: "human", content: "foo", id: "initial-message" }],
    };
    const stream = client.runs.stream(
      thread.thread_id,
      assistant.assistant_id,
      { input, streamMode: "events", config: globalConfig }
    );

    const events = assertEnded(await gatherIterator(stream), "success");
    expect(new Set(events.map((i) => i.event))).toEqual(
      new Set(["metadata", "events"])
    );

    expect(
      new Set(
        events
          .filter((i) => i.event === "events")
          .map((i) => (i.data as any).event)
      )
    ).toEqual(
      new Set([
        "on_chain_start",
        "on_chain_end",
        "on_chat_model_end",
        "on_chat_model_start",
        "on_chat_model_stream",
      ])
    );
  });

  it.concurrent("stream messages", async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    const thread = await client.threads.create();
    const input = {
      messages: [{ type: "human", content: "foo", id: "initial-message" }],
    };
    const stream = client.runs.stream(
      thread.thread_id,
      assistant.assistant_id,
      { input, streamMode: "messages", config: globalConfig }
    );

    let runId: string | null = null;
    const seenEventTypes = new Set();
    const messageIdToContent: Record<string, string> = {};
    let lastMessage: any = null;

    let chunk: any;
    for await (chunk of stream) {
      seenEventTypes.add(chunk.event);

      if (chunk.event === "metadata") {
        runId = chunk.data.run_id;
      }

      if (chunk.event === "messages/partial") {
        const message = chunk.data[0];
        messageIdToContent[message.id] = message.content;
      }

      if (chunk.event === "messages/complete") {
        const message = chunk.data[0];
        expect(message.content).not.toBeNull();
        if (message.type === "ai") {
          expect(message.content).toBe(messageIdToContent[message.id]);
        }
        lastMessage = message;
      }
    }

    expect(lastMessage).not.toBeNull();
    expect(lastMessage.content).toBe("end");

    expect(chunk).toMatchObject({ event: "end", data: { status: "success" } });
    expect(seenEventTypes).toEqual(
      new Set([
        "metadata",
        "messages/metadata",
        "messages/partial",
        "messages/complete",
        "end",
      ])
    );

    expect(runId).not.toBeNull();
    const run = await client.runs.get(thread.thread_id, runId as string);
    expect(run.status).toBe("success");
  });

  it.concurrent("stream messages tuple", async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    const thread = await client.threads.create();
    const input = {
      messages: [{ type: "human", content: "foo", id: "initial-message" }],
    };
    const stream = await client.runs.stream(
      thread.thread_id,
      assistant.assistant_id,
      {
        input,
        streamMode: "messages-tuple",
        config: globalConfig,
        streamSubgraphs: true,
      }
    );

    const chunks = assertEnded(await gatherIterator(stream), "success");
    const runId = findLast(chunks, (i) => i.event === "metadata")?.data.run_id;
    expect(runId).not.toBeUndefined();
    expect(runId).not.toBeNull();

    const messages = chunks
      .filter(
        (i): i is MessagesTupleStreamEvent =>
          i.event.startsWith("messages|") || i.event === "messages"
      )
      .map((i) => i.data[0]);

    expect(messages).toHaveLength("begin".length + "end".length + 1);
    expect(messages).toMatchObject([
      ..."begin".split("").map((c) => ({ content: c })),
      { content: "tool_call__begin" },
      ..."end".split("").map((c) => ({ content: c })),
    ]);

    const seenEventTypes = new Set(chunks.map((i) => i.event.split("|")[0]));
    expect(seenEventTypes).toEqual(new Set(["metadata", "messages"]));

    const run = await client.runs.get(thread.thread_id, runId as string);
    expect(run.status).toBe("success");
  });

  it.concurrent("stream mixed modes", async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    const thread = await client.threads.create();
    const input = {
      messages: [{ type: "human", content: "foo", id: "initial-message" }],
    };
    const stream = await client.runs.stream(
      thread.thread_id,
      assistant.assistant_id,
      { input, streamMode: ["messages", "values"], config: globalConfig }
    );

    const chunks = assertEnded(await gatherIterator(stream), "success");
    expect(chunks.at(-1)?.event).toBe("messages/complete");
    expect(chunks.filter((i) => i.event === "error").length).toBe(0);

    const messages: BaseMessage[] = findLast(
      chunks,
      (i) => i.event === "values"
    )?.data.messages;

    expect(messages.length).toBe(4);
    expect(messages.at(-1)?.content).toBe("end");

    const runId = findLast(chunks, (i) => i.event === "metadata")?.data.run_id;
    expect(runId).not.toBeNull();

    const seenEventTypes = new Set(chunks.map((i) => i.event));
    expect(seenEventTypes).toEqual(
      new Set([
        "metadata",
        "messages/metadata",
        "messages/partial",
        "messages/complete",
        "values",
      ])
    );

    const run = await client.runs.get(thread.thread_id, runId!);
    expect(run.status).toBe("success");
  });

  it.concurrent(
    "join stream returns only the requested stream modes",
    async () => {
      const assistant = await client.assistants.create({ graphId: "agent" });
      const thread = await client.threads.create();
      const run = await client.runs.create(
        thread.thread_id,
        assistant.assistant_id,
        {
          input: { messages: [{ type: "human", content: "foo" }] },
          streamMode: ["values", "updates", "messages", "messages-tuple"],
          streamResumable: true,
          config: globalConfig,
        }
      );

      const join = async (streamMode?: StreamMode | StreamMode[]) =>
        assertEnded(
          await gatherIterator(
            client.runs.joinStream(thread.thread_id, run.run_id, {
              lastEventId: "-1",
              streamMode,
            })
          ),
          "success"
        );

      const all = await join();
      expect(new Set(all.map((i) => i.event))).toEqual(
        new Set([
          "metadata",
          "values",
          "updates",
          "messages/metadata",
          "messages/partial",
          "messages/complete",
          "messages",
        ])
      );

      const messages = all.filter((i) => i.event.startsWith("messages"));
      const valuesAndMessages = all.filter(
        (i) => i.event === "values" || i.event.startsWith("messages")
      );
      expect(await join("messages")).toEqual(messages);
      expect(await join(["values", "messages-tuple"])).toEqual(
        valuesAndMessages
      );
      expect(
        await join(JSON.stringify(["values", "messages-tuple"]) as StreamMode),
        "one JSON array, as SDKs before 1.12 send"
      ).toEqual(valuesAndMessages);
      expect(await join("" as StreamMode), "empty stream_mode").toEqual(all);
      expect(
        await join("[values" as StreamMode),
        "malformed JSON array"
      ).toEqual([]);
    }
  );

  it.concurrent("join stream does not read a run on another thread", async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    const thread = await client.threads.create();
    const otherThread = await client.threads.create();
    const run = await client.runs.create(
      thread.thread_id,
      assistant.assistant_id,
      {
        input: { messages: [{ type: "human", content: "foo" }] },
        streamResumable: true,
        config: globalConfig,
      }
    );
    const join = (threadId: string) =>
      gatherIterator(
        client.runs.joinStream(threadId, run.run_id, { lastEventId: "-1" })
      );

    const events = await join(thread.thread_id);
    expect(events.map((i) => i.event)).toContain("values");
    await expect(join(otherThread.thread_id)).rejects.toThrow("HTTP 404");

    await client.runs.delete(thread.thread_id, run.run_id);
    await expect(join(thread.thread_id), "after delete").rejects.toThrow(
      "HTTP 404"
    );
  });

  it.concurrent("join of a run on another thread or of a deleted run gets a 404", async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    const thread = await client.threads.create();
    const otherThread = await client.threads.create();
    const run = await client.runs.create(
      thread.thread_id,
      assistant.assistant_id,
      {
        input: { messages: [{ type: "human", content: "foo" }] },
        config: globalConfig,
      }
    );
    await client.runs.join(thread.thread_id, run.run_id);

    await expect(
      client.runs.join(otherThread.thread_id, run.run_id),
      "on another thread"
    ).rejects.toThrow("HTTP 404");

    await client.runs.delete(thread.thread_id, run.run_id);
    await expect(
      client.runs.join(thread.thread_id, run.run_id),
      "deleted"
    ).rejects.toThrow("HTTP 404");
  });

  it.concurrent(
    "ends a late join, filtered or not, with the run's status",
    async () => {
      const assistant = await client.assistants.create({ graphId: "agent" });
      const thread = await client.threads.create();
      const run = await client.runs.create(
        thread.thread_id,
        assistant.assistant_id,
        {
          input: { messages: [{ type: "human", content: "foo" }] },
          config: globalConfig,
        }
      );
      await client.runs.join(thread.thread_id, run.run_id);

      for (const streamMode of [undefined, "values" as const]) {
        const chunks = await gatherIterator(
          client.runs.joinStream(thread.thread_id, run.run_id, { streamMode })
        );
        expect(chunks.map(({ event, data }) => ({ event, data }))).toEqual([
          { event: "end", data: { run_id: run.run_id, status: "success" } },
        ]);
      }
    }
  );

  it.concurrent(
    "ends a rolled-back stateless run's stream with rollback",
    async () => {
      const assistant = await client.assistants.create({ graphId: "delay" });
      const run = await client.runs.create(null, assistant.assistant_id, {
        input: { messages: [], delay: 5_000 },
      });
      const chunks = gatherIterator(
        client.runs.joinStream(null, run.run_id, { lastEventId: "-1" })
      );
      await expect
        .poll(
          async () => (await client.runs.get(run.thread_id, run.run_id)).status,
          { timeout: 5_000 }
        )
        .toBe("running");

      await client.runs.cancel(run.thread_id, run.run_id, false, "rollback");

      assertEnded(await chunks, "rollback");
    }
  );

  it.concurrent(
    "stateless join stream keeps subgraph events of the requested stream mode",
    async () => {
      const assistant = await client.assistants.create({ graphId: "nested" });
      const run = await client.runs.create(null, assistant.assistant_id, {
        input: { messages: [] },
        streamMode: ["values", "updates"],
        streamSubgraphs: true,
      });

      const chunks = assertEnded(
        await gatherIterator(
          client.runs.joinStream(null, run.run_id, {
            lastEventId: "-1",
            streamMode: "updates",
          })
        ),
        "success"
      );

      expect(chunks.map((i) => i.event.replace(/:[^|]+/g, ""))).toEqual([
        "updates",
        "updates|gp_two",
        "updates|gp_two|p_two",
        "updates|gp_two|p_two",
        "updates|gp_two",
        "updates",
      ]);
    }
  );

  it.concurrent(
    "human in the loop - no modification",
    { retry: 0 },
    async () => {
      const assistant = await client.assistants.create({ graphId: "agent" });
      const thread = await client.threads.create();
      const input = {
        messages: [{ type: "human", content: "foo", id: "initial-message" }],
      };
      let messages: BaseMessage[] = [];

      // (1) interrupt and then continue running, no modification
      // run until the interrupt
      let chunks = await gatherIterator(
        client.runs.stream(thread.thread_id, assistant.assistant_id, {
          input,
          interruptBefore: ["tool"],
          config: globalConfig,
        })
      );

      expect(chunks.filter((i) => i.event === "error").length).toBe(0);
      messages =
        findLast(
          chunks,
          (i): i is { event: "values"; data: { messages: BaseMessage[] } } =>
            i.event === "values" && "messages" in i.data
        )?.data.messages ?? [];

      const threadAfterInterrupt = await client.threads.get(thread.thread_id);
      expect(threadAfterInterrupt.status).toBe("interrupted");

      expect(messages.at(-1)).not.toBeNull();
      expect(messages.at(-1)?.content).toBe("begin");

      const state = await client.threads.getState(thread.thread_id);
      expect(state.next).toEqual(["tool"]);

      // continue after interrupt
      chunks = await gatherIterator(
        client.runs.stream(thread.thread_id, assistant.assistant_id, {
          input: null,
          config: globalConfig,
        })
      );

      expect(chunks.filter((i) => i.event === "error").length).toBe(0);
      messages = findLast(chunks, (i) => i.event === "values")?.data.messages;

      expect(messages.length).toBe(4);
      expect(messages[2].content).toBe("tool_call__begin");
      expect(messages.at(-1)?.content).toBe("end");

      const threadAfterContinue = await client.threads.get(thread.thread_id);
      expect(threadAfterContinue.status).toBe("idle");
    }
  );

  it.concurrent("human in the loop - modification", async () => {
    // (2) interrupt, modify the message and then continue running
    const assistant = await client.assistants.create({ graphId: "agent" });
    const thread = await client.threads.create();
    const input = {
      messages: [{ type: "human", content: "foo", id: "initial-message" }],
    };
    let messages: BaseMessage[] = [];

    // run until the interrupt
    let chunks = await gatherIterator(
      client.runs.stream(thread.thread_id, assistant.assistant_id, {
        input,
        interruptBefore: ["tool"],
        config: globalConfig,
      })
    );

    expect(chunks.filter((i) => i.event === "error").length).toBe(0);

    // edit the last message
    const lastMessage =
      findLast(
        chunks,
        (i): i is { event: "values"; data: { messages: BaseMessage[] } } =>
          i.event === "values" && "messages" in i.data
      )?.data.messages.at(-1) ?? null;

    if (!lastMessage) throw new Error("No last message");
    lastMessage.content = "modified";

    // update state
    await client.threads.updateState<AgentState>(thread.thread_id, {
      values: { messages: [lastMessage] },
    });
    await client.threads.update(thread.thread_id, {
      metadata: { modified: true },
    });

    const modifiedThread = await client.threads.get(thread.thread_id);
    expect(modifiedThread.status).toBe("interrupted");
    expect(modifiedThread.metadata?.modified).toBe(true);

    const stateAfterModify = await client.threads.getState<AgentState>(
      thread.thread_id
    );
    expect(stateAfterModify.values.messages.at(-1)?.content).toBe("modified");
    expect(stateAfterModify.next).toEqual(["tool"]);
    expect(stateAfterModify.tasks).toMatchObject([
      { id: expect.any(String), name: "tool", error: null, interrupts: [] },
    ]);

    // continue after interrupt
    chunks = await gatherIterator(
      client.runs.stream(thread.thread_id, assistant.assistant_id, {
        input: null,
        config: globalConfig,
      })
    );

    const threadAfterContinue = await client.threads.get(thread.thread_id);
    expect(threadAfterContinue.status).toBe("idle");

    expect(chunks.filter((i) => i.event === "error").length).toBe(0);
    messages = findLast(chunks, (i) => i.event === "values")?.data.messages;

    expect(messages.length).toBe(4);
    expect(messages[2].content).toBe(`tool_call__modified`);
    expect(messages.at(-1)?.content).toBe("end");

    // get the history
    const history = await client.threads.getHistory<AgentState>(
      thread.thread_id
    );
    expect(history.length).toBe(6);
    expect(history[0].next.length).toBe(0);
    expect(history[0].values.messages.length).toBe(4);
    expect(history.at(-1)?.next).toEqual(["__start__"]);
  });

  it.concurrent("interrupt before", async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    let thread = await client.threads.create();
    const input = {
      messages: [{ type: "human", content: "foo", id: "initial-message" }],
    };

    await client.runs.wait(thread.thread_id, assistant.assistant_id, {
      input,
      interruptBefore: ["agent"],
      config: globalConfig,
    });

    thread = await client.threads.get(thread.thread_id);
    expect(thread.status).toBe("interrupted");
  });

  it.concurrent("non-existent graph id", async () => {
    const thread = await client.threads.create();
    const input = {
      messages: [{ type: "human", content: "foo", id: "initial-message" }],
    };

    await expect(
      client.runs.wait(thread.thread_id, "non-existent", { input })
    ).rejects.toThrow(/No assistant found for/);

    await expect(
      gatherIterator(
        client.runs.stream(thread.thread_id, "non-existent", { input })
      )
    ).rejects.toThrow(/No assistant found for/);
  });

  const postAndDropBeforeTheResponse = async (
    path: string,
    body: Record<string, unknown>
  ) => {
    const url = new URL(path, API_URL);
    const payload = JSON.stringify(body);
    const socket = connect({ host: url.hostname, port: Number(url.port) });
    socket.write(
      [
        `POST ${url.pathname} HTTP/1.1`,
        `Host: ${url.host}`,
        "Content-Type: application/json",
        `Content-Length: ${Buffer.byteLength(payload)}`,
        "",
        payload,
      ].join("\r\n"),
      () => socket.destroy()
    );
    await once(socket, "close");
  };

  it.concurrent.for([
    { stateless: false, onDisconnect: "cancel", status: "interrupted" },
    { stateless: false, onDisconnect: "continue", status: "success" },
    { stateless: true, onDisconnect: "cancel", status: "interrupted" },
    { stateless: true, onDisconnect: "continue", status: "success" },
  ] as const)(
    "stream request dropped before the response (stateless: $stateless, on_disconnect: $onDisconnect) leaves the run $status",
    async ({ stateless, onDisconnect, status }) => {
      const assistant = await client.assistants.create({ graphId: "agent" });
      const marker = randomUUID();
      const thread = stateless ? undefined : await client.threads.create();

      await postAndDropBeforeTheResponse(
        stateless
          ? "/runs/stream"
          : `/threads/${thread!.thread_id}/runs/stream`,
        {
          assistant_id: assistant.assistant_id,
          input: { messages: [{ type: "human", content: "foo" }], sleep: 1 },
          config: globalConfig,
          metadata: { marker },
          on_completion: "keep",
          on_disconnect: onDisconnect,
          stream_resumable: true,
        }
      );

      const findRun = async () => {
        const [owner] = stateless
          ? await client.threads.search({ metadata: { marker } })
          : [thread!];
        if (owner == null) return undefined;
        const [run] = await client.runs.list(owner.thread_id);
        return run;
      };
      let run = await findRun();
      for (let attempt = 0; run == null && attempt < 50; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        run = await findRun();
      }
      expect(run).toBeDefined();

      await client.runs.join(run!.thread_id, run!.run_id);
      expect((await client.runs.get(run!.thread_id, run!.run_id)).status).toBe(
        status
      );
    }
  );

  it.concurrent.for([
    { onDisconnect: "cancel", threadLeft: false },
    { onDisconnect: "continue", threadLeft: true },
  ] as const)(
    "stateless stream request deleted on completion and dropped before the response (on_disconnect: $onDisconnect) leaves its thread: $threadLeft",
    async ({ onDisconnect, threadLeft }) => {
      const assistant = await client.assistants.create({ graphId: "agent" });
      const marker = randomUUID();

      await postAndDropBeforeTheResponse("/runs/stream", {
        assistant_id: assistant.assistant_id,
        input: { messages: [{ type: "human", content: "foo" }], sleep: 3 },
        config: globalConfig,
        metadata: { marker },
        on_disconnect: onDisconnect,
        stream_resumable: true,
      });
      await new Promise((resolve) => setTimeout(resolve, 1000));

      const threads = await client.threads.search({ metadata: { marker } });
      expect(threads.length > 0).toBe(threadLeft);

      // The run writes the store key the shared state tests read; let it end.
      await vi.waitFor(
        async () =>
          expect(
            await client.threads.search({ metadata: { marker } })
          ).toHaveLength(0),
        { timeout: 10_000 }
      );
    }
  );

  it.concurrent("cancelling a pending stateless run with wait deletes it and its thread", async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    const run = await client.runs.create(null, assistant.assistant_id, {
      input: { messages: [{ type: "human", content: "foo" }] },
      config: globalConfig,
      afterSeconds: 30,
    });

    await client.runs.cancel(run.thread_id, run.run_id, true);

    await expect(client.threads.get(run.thread_id)).rejects.toThrow(/HTTP 404/);
  });

  it.concurrent("cancelling a pending stateless run keeps its thread and the other runs on it", async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    const input = { messages: [{ type: "human", content: "foo" }] };
    const pending = await client.runs.create(null, assistant.assistant_id, {
      input,
      config: globalConfig,
      afterSeconds: 30,
    });
    const other = await client.runs.create(
      pending.thread_id,
      assistant.assistant_id,
      { input, config: globalConfig, multitaskStrategy: "enqueue" }
    );

    await client.runs.cancel(pending.thread_id, pending.run_id);
    await client.runs.join(pending.thread_id, other.run_id);

    expect(
      (await client.runs.get(pending.thread_id, other.run_id)).status
    ).toBe("success");
  });

  it("keeps the interrupts a resume by id answers out of its run stream", async () => {
    const thread = await client.threads.create();
    const context = { tenant: "t", interrupt: true };
    const first = await client.runs.wait(thread.thread_id, "factory_context", {
      input: {},
      context,
    });
    const [{ id }] = first.__interrupt__;

    const events = assertEnded(
      await gatherIterator(
        client.runs.stream(thread.thread_id, "factory_context", {
          command: { resume: { [id]: "continue" } },
          context,
        })
      ),
      "success"
    );

    expect(events.map(({ event }) => event)).not.toContain("interrupts");
  });

  it.concurrent("a plain run after a fork continues from the forked branch", async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    const thread = await client.threads.create();
    const send = (content: string, checkpointId?: string) =>
      client.runs.wait(thread.thread_id, assistant.assistant_id, {
        input: { messages: [{ type: "human", content }] },
        config: globalConfig,
        checkpointId,
      });

    await send("first");
    const history = await client.threads.getHistory(thread.thread_id);
    await send("edited", history.at(-1)?.checkpoint.checkpoint_id);
    const values = (await send("second")) as AgentState;

    expect(
      values.messages
        .filter((message) => message.type === "human")
        .map((message) => message.content)
    ).toEqual(["edited", "second"]);
  });
});

describe("checkpoint joins", () => {
  type StreamPart = { id?: string; event: string; data: any };
  type RunRef = { thread_id: string; run_id: string };

  const STEP_MODES: StreamMode[] = [
    "values",
    "updates",
    "custom",
    "messages-tuple",
  ];
  const STEPS_RUN = [
    "metadata",
    "values 0",
    "custom 1",
    "messages 1",
    "updates 1",
    "values 1",
    "custom 2",
    "messages 2",
    "updates 2",
    "values 2",
    "custom 3",
    "messages 3",
    "updates 3",
    "values 3",
    "end",
  ];

  const stepOf = ({ event, data }: StreamPart): number => {
    if (event === "messages") return data[1].langgraph_step;
    if (event === "custom") return data.step;
    const { messages } =
      event === "updates" ? Object.values<any>(data)[0] : data;
    return Number(messages?.at(-1)?.content ?? 0);
  };
  const summarize = (parts: StreamPart[]) =>
    parts.map((part) =>
      part.event === "metadata" || part.event === "end"
        ? part.event
        : `${part.event} ${stepOf(part)}`
    );

  const startSteps = (threadId: string, delay?: number) =>
    client.runs.create(threadId, "steps", {
      input: { messages: [], delay },
      streamMode: STEP_MODES,
    });
  const runSteps = async (threadId: string) => {
    const run = await startSteps(threadId);
    await client.runs.join(threadId, run.run_id);
    return run;
  };
  const checkpointOfStep = async (threadId: string, step: number) =>
    (await client.threads.getHistory(threadId)).find(
      (state) => state.metadata?.step === step
    )?.checkpoint.checkpoint_id ?? undefined;
  const joinRun = (
    run: RunRef,
    options: {
      lastEventId?: string;
      checkpointId?: string;
      streamMode?: StreamMode;
    }
  ) =>
    gatherIterator(client.runs.joinStream(run.thread_id, run.run_id, options));

  it.concurrent("a run's stream and its joins carry none of its checkpoint marks", async () => {
    const thread = await client.threads.create();
    const streamed = await gatherIterator(
      client.runs.stream(thread.thread_id, "steps", {
        input: { messages: [] },
        streamMode: STEP_MODES,
      })
    );
    const run = {
      thread_id: thread.thread_id,
      run_id: streamed[0].data.run_id,
    };

    expect(summarize(streamed)).toEqual(STEPS_RUN);
    expect(await joinRun(run, { lastEventId: "-1" })).toEqual(streamed);
  });

  it.concurrent("the thread's stream carries none of its runs' checkpoint marks", async () => {
    const thread = await client.threads.create();
    const run = await runSteps(thread.thread_id);

    const fromThread: StreamPart[] = [];
    for await (const part of client.threads.joinStream(thread.thread_id, {
      lastEventId: "-",
    })) {
      if (part.data.status === "run_done") break;
      fromThread.push(part);
    }
    const fromRun = await joinRun(run, { lastEventId: "-1" });

    const withoutIds = (parts: StreamPart[]) =>
      parts.map(({ event, data }) => ({ event, data }));
    expect(summarize(fromThread)).toEqual(STEPS_RUN.slice(0, -1));
    expect(withoutIds(fromThread)).toEqual(withoutIds(fromRun.slice(0, -1)));
  });

  it.concurrent("a join from a checkpoint mid-run gets metadata, then only the events after that checkpoint", async () => {
    const thread = await client.threads.create();
    const run = await startSteps(thread.thread_id, 300);
    for await (const part of client.runs.joinStream(
      thread.thread_id,
      run.run_id,
      { lastEventId: "-1" }
    )) {
      if (part.event === "values" && stepOf(part) === 1) break;
    }

    const fromStepOne = await joinRun(run, {
      lastEventId: "-1",
      checkpointId: await checkpointOfStep(thread.thread_id, 1),
    });
    const whole = await joinRun(run, { lastEventId: "-1" });

    expect(summarize(whole)).toEqual(STEPS_RUN);
    expect(fromStepOne).toEqual([
      {
        id: expect.any(String),
        event: "metadata",
        data: { run_id: run.run_id, attempt: 1 },
      },
      ...whole.slice(summarize(whole).indexOf("values 1") + 1),
    ]);
  });

  it.concurrent("a join from another run's checkpoint or an unknown one gets the whole run", async () => {
    const thread = await client.threads.create();
    await runSteps(thread.thread_id);
    const previousHead = await checkpointOfStep(thread.thread_id, 3);
    const run = await runSteps(thread.thread_id);
    const whole = await joinRun(run, { lastEventId: "-1" });

    expect(
      await joinRun(run, { lastEventId: "-1", checkpointId: previousHead }),
      "from the head before the run"
    ).toEqual(whole);
    expect(
      await joinRun(run, { lastEventId: "-1", checkpointId: randomUUID() }),
      "from an unknown checkpoint"
    ).toEqual(whole);
  });

  it.concurrent("a join of a run that saves no checkpoint until it ends, from the head it started from, gets the whole run", async () => {
    const thread = await client.threads.create();
    await runSteps(thread.thread_id);
    const head = await checkpointOfStep(thread.thread_id, 3);
    const run = await client.runs.create(thread.thread_id, "steps", {
      input: { messages: [] },
      streamMode: STEP_MODES,
      config: { configurable: { __pregel_durability: "exit" } },
    });
    await client.runs.join(thread.thread_id, run.run_id);
    const whole = await joinRun(run, { lastEventId: "-1" });

    expect(
      await joinRun(run, { lastEventId: "-1", checkpointId: head })
    ).toEqual(whole);
  });

  it.concurrent("a Last-Event-ID other than -1 wins over checkpoint_id", async () => {
    const thread = await client.threads.create();
    const run = await runSteps(thread.thread_id);
    const checkpointId = await checkpointOfStep(thread.thread_id, 1);
    const whole = await joinRun(run, { lastEventId: "-1" });

    expect(
      summarize(await joinRun(run, { lastEventId: whole[1].id, checkpointId }))
    ).toEqual(STEPS_RUN.slice(2));
  });

  it.concurrent("a rejoin after a checkpoint join continues with the event after the last one it saw", async () => {
    const thread = await client.threads.create();
    const run = await runSteps(thread.thread_id);
    const checkpointId = await checkpointOfStep(thread.thread_id, 1);
    const fromStepOne = await joinRun(run, { lastEventId: "-1", checkpointId });

    expect(summarize(fromStepOne)).toEqual(["metadata", ...STEPS_RUN.slice(6)]);
    expect(
      await joinRun(run, { lastEventId: fromStepOne[0].id, checkpointId }),
      "after the metadata"
    ).toEqual(fromStepOne.slice(1));
    expect(
      await joinRun(run, { lastEventId: fromStepOne[1].id, checkpointId }),
      "after the first event"
    ).toEqual(fromStepOne.slice(2));
  });

  it.concurrent("a checkpoint join's metadata goes through stream_mode like any other event", async () => {
    const thread = await client.threads.create();
    const run = await runSteps(thread.thread_id);
    const checkpointId = await checkpointOfStep(thread.thread_id, 1);

    expect(
      summarize(
        await joinRun(run, {
          lastEventId: "-1",
          checkpointId,
          streamMode: "values",
        })
      )
    ).toEqual(["values 2", "values 3", "end"]);
  });

  it.concurrent("a join of a run by its id alone starts from a checkpoint like a join by its thread", async () => {
    const thread = await client.threads.create();
    const run = await runSteps(thread.thread_id);
    const checkpointId = await checkpointOfStep(thread.thread_id, 1);

    expect(
      await gatherIterator(
        client.runs.joinStream(null, run.run_id, {
          lastEventId: "-1",
          checkpointId,
        })
      )
    ).toEqual(await joinRun(run, { lastEventId: "-1", checkpointId }));
  });

  it.concurrent("a join of a Command resume from the checkpoint it resumed gets the whole run", async () => {
    const thread = await client.threads.create();
    const asked = await client.runs.create(thread.thread_id, "agent", {
      input: { messages: [{ type: "human", content: "foo" }], interrupt: true },
      config: globalConfig,
    });
    await client.runs.join(thread.thread_id, asked.run_id);
    const [resumed] = await client.threads.getHistory(thread.thread_id, {
      limit: 1,
    });
    const resume = await client.runs.create(thread.thread_id, "agent", {
      command: { resume: "yes", update: { keyOne: "from the resume" } },
      config: globalConfig,
    });
    await client.runs.join(thread.thread_id, resume.run_id);
    const whole = await joinRun(resume, { lastEventId: "-1" });

    expect(
      whole[1],
      "the update the resume streams before its first checkpoint"
    ).toMatchObject({ event: "values", data: { keyOne: "from the resume" } });
    expect(
      await joinRun(resume, {
        lastEventId: "-1",
        checkpointId: resumed.checkpoint.checkpoint_id ?? undefined,
      })
    ).toEqual(whole);
  });

  it.concurrent("rejects a checkpoint_id that isn't a UUID on both join routes", async () => {
    for (const threadId of [randomUUID(), null]) {
      await expect(
        gatherIterator(
          client.runs.joinStream(threadId, randomUUID(), {
            checkpointId: "not-a-uuid",
          })
        ),
        threadId == null ? "the run route" : "the thread's run route"
      ).rejects.toThrow("HTTP 400");
    }
  });
});

describe("shared state", () => {
  beforeEach(() => truncate(API_URL, { store: true }));

  it("should be able to set and return data from store in config", async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    const thread = await client.threads.create();

    const input = {
      messages: [{ type: "human", content: "foo", id: "initial-message" }],
    };
    const config = {
      configurable: {
        user_id: "start_user_id",
      },
    };

    // Run with the default `globalConfig`
    const res1 = (await client.runs.wait(
      thread.thread_id,
      assistant.assistant_id,
      { input, config }
    )) as Awaited<Record<string, any>>;
    expect(res1.sharedStateFromStoreConfig).toBeDefined();
    expect(res1.sharedStateFromStoreConfig.id).toBeDefined();
    expect(res1.sharedStateFromStoreConfig.id).toBe(
      config.configurable.user_id
    );
  });

  it("Should be able to use the store client to fetch values", async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    const thread = await client.threads.create();

    const input = {
      messages: [{ type: "human", content: "foo", id: "initial-message" }],
    };
    const config = {
      configurable: {
        user_id: "start_user_id",
      },
    };

    // For shared state
    const namespace = ["sharedState", "data"];
    const key = "user_id";

    // Run with the default `globalConfig`
    const res1 = (await client.runs.wait(
      thread.thread_id,
      assistant.assistant_id,
      { input, config }
    )) as Awaited<Record<string, any>>;
    expect(res1.sharedStateFromStoreConfig).toBeDefined();
    expect(res1.sharedStateFromStoreConfig.id).toBeDefined();
    expect(res1.sharedStateFromStoreConfig.id).toBe(
      config.configurable.user_id
    );

    // Fetch data from store client
    const storeRes = await client.store.getItem(namespace, key);
    expect(storeRes).toBeDefined();
    expect(storeRes?.value).toBeDefined();
    expect(storeRes?.value).toEqual({ id: config.configurable.user_id });
  });
});

describe("StoreClient", () => {
  beforeEach(async () => truncate(API_URL, { store: true }));

  it("Should be able to use the store client methods", async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    const thread = await client.threads.create();

    const input = {
      messages: [
        {
          type: "human",
          content: "___check_state_value",
          id: "initial-message",
        },
      ],
    };
    const config = {
      configurable: {
        user_id: "start_user_id",
      },
    };

    // For shared state
    const namespace = ["inputtedState", "data"];
    const key = "my_key";

    // Set the value
    await client.store.putItem(namespace, key, { isTrue: true });

    // Invoke the graph and ensure the value is set
    // When the graph is invoked with this input, it will route to
    // a special node that throws an error if the value is not set.
    await client.runs.wait(thread.thread_id, assistant.assistant_id, {
      input,
      config,
    });

    // Verify it can be fetched
    const storeRes = await client.store.getItem(namespace, key);
    expect(storeRes).toBeDefined();
    expect(storeRes?.value).toBeDefined();
    expect(storeRes?.value).toEqual({ isTrue: true });

    await client.store.deleteItem(namespace, key);
    const storeResAfterDelete = await client.store.getItem(namespace, key);
    expect(storeResAfterDelete).toBe(null);
  });

  it("Can put, search, list, get and delete", async () => {
    const namespace = ["allMethods", "data"];
    const key = randomUUID();
    const value = { foo: "bar" };

    // Try searching when no values are present.
    const searchRes = await client.store.searchItems(namespace);
    expect(searchRes.items).toBeDefined();
    expect(searchRes.items.length).toBe(0);

    // Try listing when no values are present.
    const listRes = await client.store.listNamespaces();
    expect(listRes.namespaces).toBeDefined();
    expect(listRes.namespaces.length).toBe(0);

    // Put an item
    await client.store.putItem(namespace, key, value);

    // Get the item
    const getRes = await client.store.getItem(namespace, key);
    expect(getRes).toBeDefined();
    expect(getRes?.value).toEqual(value);

    const searchResAfterPut = await client.store.searchItems(namespace);

    expect(searchResAfterPut.items).toBeDefined();
    expect(searchResAfterPut.items.length).toBe(1);
    expect(searchResAfterPut.items[0].key).toBe(key);
    expect(searchResAfterPut.items[0].value).toEqual(value);
    expect(searchResAfterPut.items[0].createdAt).toBeDefined();
    expect(searchResAfterPut.items[0].updatedAt).toBeDefined();

    const updatedValue = { foo: "baz" };
    await client.store.putItem(namespace, key, updatedValue);

    const getResAfterUpdate = await client.store.getItem(namespace, key);
    expect(getResAfterUpdate).toBeDefined();
    expect(getResAfterUpdate?.value).toEqual(updatedValue);

    const searchResAfterUpdate = await client.store.searchItems(namespace);

    expect(searchResAfterUpdate.items).toBeDefined();
    expect(searchResAfterUpdate.items.length).toBe(1);
    expect(searchResAfterUpdate.items[0].key).toBe(key);
    expect(searchResAfterUpdate.items[0].value).toEqual(updatedValue);

    expect(
      new Date(searchResAfterUpdate.items[0].updatedAt).getTime()
    ).toBeGreaterThan(new Date(searchResAfterPut.items[0].updatedAt).getTime());

    const listResAfterPut = await client.store.listNamespaces();
    expect(listResAfterPut.namespaces).toBeDefined();
    expect(listResAfterPut.namespaces.length).toBe(1);
    expect(listResAfterPut.namespaces[0]).toEqual(namespace);

    await client.store.deleteItem(namespace, key);

    const getResAfterDelete = await client.store.getItem(namespace, key);
    expect(getResAfterDelete).toBeNull();

    const searchResAfterDelete = await client.store.searchItems(namespace);
    expect(searchResAfterDelete.items).toBeDefined();
    expect(searchResAfterDelete.items.length).toBe(0);
  });
});

describe("subgraphs", () => {
  it.concurrent("get subgraphs", { timeout: 10_000 }, async () => {
    const assistant = await client.assistants.create({ graphId: "nested" });

    expect(
      Object.keys(await client.assistants.getSubgraphs(assistant.assistant_id))
    ).toEqual(["gp_two"]);

    const subgraphs = await client.assistants.getSubgraphs(
      assistant.assistant_id,
      { recurse: true }
    );

    expect(Object.keys(subgraphs)).toEqual(["gp_two", "gp_two|p_two"]);
    expect(subgraphs).toMatchObject({
      gp_two: {
        state: {
          type: "object",
          properties: {
            parent: {
              type: "string",
              enum: ["parent_one", "parent_two"],
            },
            messages: { type: "array" },
          },
        },
      },
      "gp_two|p_two": {
        state: {
          type: "object",
          properties: {
            child: {
              type: "string",
              enum: ["child_one", "child_two"],
            },
            messages: { type: "array" },
          },
        },
      },
    });
  });

  // (1) interrupt and then continue running, no modification
  it.concurrent("human in the loop - no modification", async () => {
    const assistant = await client.assistants.create({ graphId: "weather" });
    const thread = await client.threads.create();

    // run until the interrupt
    let lastMessageBeforeInterrupt: { content?: string } | null = null;
    const chunks = assertEnded(
      await gatherIterator(
        client.runs.stream(thread.thread_id, assistant.assistant_id, {
          input: {
            messages: [{ role: "human", content: "SF", id: "initial-message" }],
          },
          interruptBefore: ["tool"],
        })
      ),
      "success"
    );

    for (const chunk of chunks) {
      if (chunk.event === "values" && "messages" in chunk.data) {
        lastMessageBeforeInterrupt =
          chunk.data.messages[chunk.data.messages.length - 1];
      }

      if (chunk.event === "error") {
        throw new Error(chunk.data.error);
      }
    }

    expect(lastMessageBeforeInterrupt?.content).toBe("SF");
    expect(chunks).toEqual([
      {
        event: "metadata",
        data: { run_id: expect.any(String), attempt: 1 },
        id: "0",
      },
      {
        event: "values",
        data: {
          messages: [
            {
              content: "SF",
              additional_kwargs: {},
              response_metadata: {},
              type: "human",
              id: "initial-message",
            },
          ],
        },
        id: "2",
      },
      {
        event: "values",
        data: {
          messages: [
            {
              content: "SF",
              additional_kwargs: {},
              response_metadata: {},
              type: "human",
              id: "initial-message",
            },
          ],
          route: "weather",
        },
        id: "4",
      },
      {
        data: {
          __interrupt__: [],
        },
        event: "values",
        id: "6",
      },
    ]);

    const state = await client.threads.getState(thread.thread_id);
    expect(state.next).toEqual(["weather_graph"]);
    expect(state.tasks).toEqual([
      {
        id: expect.any(String),
        name: "weather_graph",
        path: ["__pregel_pull", "weather_graph"],
        error: null,
        interrupts: [],
        checkpoint: {
          checkpoint_ns: expect.stringMatching(/^weather_graph:/),
          thread_id: expect.any(String),
        },
        state: null,
        result: null,
      },
    ]);

    const stateRecursive = await client.threads.getState(
      thread.thread_id,
      undefined,
      { subgraphs: true }
    );

    expect(stateRecursive.next).toEqual(["weather_graph"]);
    expect(stateRecursive.tasks).toEqual([
      {
        id: expect.any(String),
        name: "weather_graph",
        path: ["__pregel_pull", "weather_graph"],
        error: null,
        interrupts: [],
        checkpoint: null,
        result: null,
        state: {
          values: {
            city: "San Francisco",
            messages: [
              {
                content: "SF",
                additional_kwargs: {},
                response_metadata: {},
                type: "human",
                id: "initial-message",
              },
            ],
          },
          next: ["weather_node"],
          tasks: [
            {
              id: expect.any(String),
              name: "weather_node",
              path: ["__pregel_pull", "weather_node"],
              error: null,
              interrupts: [],
              checkpoint: null,
              state: null,
              result: null,
            },
          ],
          metadata: expect.any(Object),
          created_at: expect.any(String),
          checkpoint: expect.any(Object),
          parent_checkpoint: expect.any(Object),
          // TODO: Deprecated, double-check if not used in Studio
          // checkpoint_id: expect.any(String),
          // parent_checkpoint_id: expect.any(String),
        },
      },
    ]);

    const threadAfterInterrupt = await client.threads.get(thread.thread_id);
    expect(threadAfterInterrupt.status).toBe("interrupted");

    // continue after interrupt
    const chunksSubgraph = assertEnded(
      await gatherIterator(
        client.runs.stream(thread.thread_id, assistant.assistant_id, {
          input: null,
          streamMode: ["values", "updates"],
          streamSubgraphs: true,
        })
      ),
      "success"
    );

    expect(chunksSubgraph.filter((i) => i.event === "error")).toEqual([]);
    expect(chunksSubgraph.at(-1)?.event).toBe("values");

    const continueMessages = chunksSubgraph.findLast(
      (i) => i.event === "values"
    )?.data.messages;

    expect(continueMessages.length).toBe(2);
    expect(continueMessages[0].content).toBe("SF");
    expect(continueMessages[1].content).toBe("It's sunny in San Francisco!");
    const chunksSubgraphWithoutCheckpoints = chunksSubgraph
      .filter((chunk) => !chunk.event.startsWith("checkpoints"))
      .map(({ id: _id, ...chunk }) => chunk);
    expect(chunksSubgraphWithoutCheckpoints).toEqual([
      {
        event: "metadata",
        data: { run_id: expect.any(String), attempt: 1 },
      },
      {
        event: "values",
        data: {
          messages: [
            {
              content: "SF",
              additional_kwargs: {},
              response_metadata: {},
              type: "human",
              id: "initial-message",
            },
          ],
          route: "weather",
        },
      },
      {
        event: expect.stringMatching(/^values\|weather_graph:/),
        data: {
          messages: [
            {
              content: "SF",
              additional_kwargs: {},
              response_metadata: {},
              type: "human",
              id: "initial-message",
            },
          ],
          city: "San Francisco",
        },
      },
      {
        event: expect.stringMatching(/^updates\|weather_graph:/),
        data: {
          weather_node: {
            messages: [
              {
                content: "It's sunny in San Francisco!",
                additional_kwargs: {},
                response_metadata: {},
                type: "ai",
                id: expect.any(String),
                tool_calls: [],
                invalid_tool_calls: [],
              },
            ],
          },
        },
      },
      {
        event: expect.stringMatching(/^values\|weather_graph:/),
        data: {
          messages: [
            {
              content: "SF",
              additional_kwargs: {},
              response_metadata: {},
              type: "human",
              id: "initial-message",
            },
            {
              content: "It's sunny in San Francisco!",
              additional_kwargs: {},
              response_metadata: {},
              type: "ai",
              id: expect.any(String),
              tool_calls: [],
              invalid_tool_calls: [],
            },
          ],
          city: "San Francisco",
        },
      },
      {
        event: "updates",
        data: {
          weather_graph: {
            messages: [
              {
                content: "SF",
                additional_kwargs: {},
                response_metadata: {},
                type: "human",
                id: "initial-message",
              },
              {
                content: "It's sunny in San Francisco!",
                additional_kwargs: {},
                response_metadata: {},
                type: "ai",
                id: expect.any(String),
                tool_calls: [],
                invalid_tool_calls: [],
              },
            ],
          },
        },
      },
      {
        event: "values",
        data: {
          messages: [
            {
              content: "SF",
              additional_kwargs: {},
              response_metadata: {},
              type: "human",
              id: "initial-message",
            },
            {
              content: "It's sunny in San Francisco!",
              additional_kwargs: {},
              response_metadata: {},
              type: "ai",
              id: expect.any(String),
              tool_calls: [],
              invalid_tool_calls: [],
            },
          ],
          route: "weather",
        },
      },
    ]);

    const threadAfterContinue = await client.threads.get(thread.thread_id);
    expect(threadAfterContinue.status).toBe("idle");
  });

  // (2) interrupt, modify the message and then continue running
  it.concurrent("human in the loop - modification", async () => {
    const assistant = await client.assistants.create({ graphId: "weather" });
    const thread = await client.threads.create();
    const input = {
      messages: [{ role: "human", content: "SF", id: "initial-message" }],
    };

    // run until the interrupt (same as before)
    let chunks = await gatherIterator(
      client.runs.stream(thread.thread_id, assistant.assistant_id, { input })
    );
    expect(chunks.filter((i) => i.event === "error")).toEqual([]);

    // get state after interrupt
    const state = await client.threads.getState(thread.thread_id);
    expect(state.next).toEqual(["weather_graph"]);
    expect(state.tasks).toEqual([
      {
        id: expect.any(String),
        name: "weather_graph",
        path: ["__pregel_pull", "weather_graph"],
        error: null,
        interrupts: [],
        checkpoint: {
          checkpoint_ns: expect.stringMatching(/^weather_graph:/),
          thread_id: expect.any(String),
        },
        state: null,
        result: null,
      },
    ]);

    // edit the city in the subgraph state
    await client.threads.updateState(thread.thread_id, {
      values: { city: "LA" },
      checkpoint: state.tasks[0].checkpoint ?? undefined,
    });

    // get inner state after update
    const innerState = await client.threads.getState<{ city: string }>(
      thread.thread_id,
      state.tasks[0].checkpoint ?? undefined
    );

    expect(innerState.values.city).toBe("LA");
    expect(innerState.next).toEqual(["weather_node"]);
    expect(innerState.tasks).toEqual([
      {
        id: expect.any(String),
        name: "weather_node",
        path: ["__pregel_pull", "weather_node"],
        error: null,
        interrupts: [],
        checkpoint: null,
        state: null,
        result: null,
      },
    ]);

    // continue after interrupt
    chunks = assertEnded(
      await gatherIterator(
        client.runs.stream(thread.thread_id, assistant.assistant_id, {
          input: null,
        })
      ),
      "success"
    );

    expect(chunks.filter((i) => i.event === "error")).toEqual([]);
    expect(chunks.at(-1)?.event).toBe("values");

    const continueMessages = findLast(chunks, (i) => i.event === "values")?.data
      .messages;

    expect(continueMessages.length).toBe(2);
    expect(continueMessages[0].content).toBe("SF");
    expect(continueMessages[1].content).toBe("It's sunny in LA!");

    // get the history for the root graph
    const history = await client.threads.getHistory<{
      messages: BaseMessageLike[];
    }>(thread.thread_id);
    expect(history.length).toBe(4);
    expect(history[0].next.length).toBe(0);
    expect(history[0].values.messages.length).toBe(2);
    expect(history[history.length - 1].next).toEqual(["__start__"]);

    // get inner history
    const innerHistory = await client.threads.getHistory<{
      messages: BaseMessageLike[];
      city: string;
    }>(thread.thread_id, {
      checkpoint: state.tasks[0].checkpoint ?? undefined,
    });
    expect(innerHistory.length).toBe(5);
    expect(innerHistory[0].next.length).toBe(0);
    expect(innerHistory[0].values.messages.length).toBe(2);
    expect(innerHistory[innerHistory.length - 1].next).toEqual(["__start__"]);
  });

  it.concurrent("interrupt inside node", async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });

    let thread = await client.threads.create();
    await client.runs.wait(thread.thread_id, assistant.assistant_id, {
      input: {
        messages: [{ role: "human", content: "SF", id: "initial-message" }],
        interrupt: true,
      },
      config: globalConfig,
    });

    const state = await client.threads.getState(thread.thread_id);
    expect(state.next).toEqual(["agent"]);
    expect(state.tasks).toMatchObject([
      {
        id: expect.any(String),
        name: "agent",
        path: ["__pregel_pull", "agent"],
        error: null,
        interrupts: [
          {
            id: expect.any(String),
            value: "i want to interrupt",
          },
        ],
        checkpoint: null,
        state: null,
        result: null,
      },
    ]);

    thread = await client.threads.get(thread.thread_id);
    expect(thread.status).toBe("interrupted");
    expect(thread.interrupts).toMatchObject({
      [state.tasks[0].id]: [
        {
          id: expect.any(String),
          value: "i want to interrupt",
        },
      ],
    });

    const stream = assertEnded(
      await gatherIterator(
        client.runs.stream(thread.thread_id, assistant.assistant_id, {
          command: { resume: "i want to resume" },
        })
      ),
      "success"
    );

    expect(stream.at(-1)?.event).toBe("values");
    expect(stream.at(-1)?.data.messages.length).toBe(4);
  });

  it.concurrent("refuses a stale answer only when the run sets strict_resume", async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    const thread = await client.threads.create();
    await client.runs.wait(thread.thread_id, assistant.assistant_id, {
      input: {
        messages: [{ role: "human", content: "SF", id: "initial-message" }],
        interrupt: true,
      },
      config: globalConfig,
    });

    const answerStaleCard = async (strictResume: boolean) => {
      const response = await fetch(
        new URL(`/threads/${thread.thread_id}/runs`, API_URL),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            assistant_id: assistant.assistant_id,
            command: { resume: { ["0".repeat(32)]: "yes" } },
            config: globalConfig,
            strict_resume: strictResume,
          }),
        }
      );
      const { run_id } = await response.json();
      await client.runs.join(thread.thread_id, run_id);
      return (await client.runs.get(thread.thread_id, run_id)).status;
    };

    expect(await answerStaleCard(true)).toBe("error");
    expect((await client.threads.get(thread.thread_id)).status).toBe(
      "interrupted"
    );
    expect(await answerStaleCard(false)).toBe("success");
  });
});

describe("errors", () => {
  it.concurrent("stream", async () => {
    const assistant = await client.assistants.create({ graphId: "error" });
    const thread = await client.threads.create();

    const stream = assertEnded(
      await gatherIterator(
        client.runs.stream(thread.thread_id, assistant.assistant_id, {
          input: { messages: [] },
          streamMode: ["debug", "events"],
        })
      ),
      "error"
    );

    expect(stream.at(-1)).toMatchObject({
      event: "error",
      data: {
        error: "CustomError",
        message: "Boo!",
      },
    });
  });

  it.concurrent("create + join", async () => {
    const assistant = await client.assistants.create({ graphId: "error" });
    const thread = await client.threads.create();

    const run = await client.runs.create(
      thread.thread_id,
      assistant.assistant_id,
      { input: { messages: [] } }
    );

    await client.runs.join(thread.thread_id, run.run_id);
    const runState = await client.runs.get(thread.thread_id, run.run_id);
    expect(runState.status).toEqual("error");
  });

  it.concurrent("create + stream join", async () => {
    const assistant = await client.assistants.create({ graphId: "error" });
    const thread = await client.threads.create();

    const run = await client.runs.create(
      thread.thread_id,
      assistant.assistant_id,
      { input: { messages: [] } }
    );

    const stream = assertEnded(
      await gatherIterator(
        client.runs.joinStream(thread.thread_id, run.run_id, {
          lastEventId: "-1",
        })
      ),
      "error"
    );

    expect(stream.at(-1)).toMatchObject({
      event: "error",
      data: {
        error: "CustomError",
        message: "Boo!",
      },
    });

    const runState = await client.runs.get(thread.thread_id, run.run_id);
    expect(runState.status).toEqual("error");
  });

  it.concurrent(
    "create + stream join keeps the error when filtering stream modes",
    async () => {
      const assistant = await client.assistants.create({ graphId: "error" });
      const thread = await client.threads.create();

      const run = await client.runs.create(
        thread.thread_id,
        assistant.assistant_id,
        { input: { messages: [] } }
      );

      const stream = assertEnded(
        await gatherIterator(
          client.runs.joinStream(thread.thread_id, run.run_id, {
            lastEventId: "-1",
            streamMode: "updates",
          })
        ),
        "error"
      );

      expect(stream).toMatchObject([
        { event: "error", data: { error: "CustomError", message: "Boo!" } },
      ]);
    }
  );
});

describe("long running tasks", () => {
  it.concurrent.for([1000, 8000, 12000])(
    "long running task with %dms delay",
    { timeout: 15_000 },
    async (delay) => {
      const assistant = await client.assistants.create({ graphId: "delay" });
      const thread = await client.threads.create();

      const run = await client.runs.create(
        thread.thread_id,
        assistant.assistant_id,
        {
          input: { messages: [], delay },
          config: globalConfig,
        }
      );

      await client.runs.join(thread.thread_id, run.run_id);

      const runState = await client.runs.get(thread.thread_id, run.run_id);
      expect(runState.status).toEqual("success");

      const runResult = await client.threads.getState<{
        messages: BaseMessageLike[];
        delay: number;
      }>(thread.thread_id);

      expect(runResult.values.messages).toMatchObject([
        { content: `finished after ${delay}ms` },
      ]);
    }
  );
});

describe("command update state", () => {
  it("updates state via commands", async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    const thread = await client.threads.create();

    interface StateSchema {
      keyOne: string;
      keyTwo: string;
    }

    const input = { messages: [{ role: "human", content: "foo" }] };

    // dict-based updates
    await client.runs.wait(thread.thread_id, assistant.assistant_id, {
      input,
      config: globalConfig,
    });

    const stream = await gatherIterator(
      client.runs.stream(thread.thread_id, assistant.assistant_id, {
        command: { update: { keyOne: "value3", keyTwo: "value4" } },
        config: globalConfig,
      })
    );
    expect(stream.filter((chunk) => chunk.event === "error")).toEqual([]);

    const state = await client.threads.getState<StateSchema>(thread.thread_id);
    expect(state.values).toMatchObject({ keyOne: "value3", keyTwo: "value4" });
  });

  // TODO: upgrade to latest LangGraph after
  // https://github.com/langchain-ai/langgraphjs/pull/776 has landed
  it.skip("list-based updates", async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    const thread = await client.threads.create();

    interface StateSchema {
      keyOne: string;
      keyTwo: string;
    }

    const input = { messages: [{ role: "human", content: "foo" }] };

    // list-based updates
    await client.runs.wait(thread.thread_id, assistant.assistant_id, {
      input,
      config: globalConfig,
    });
    const stream = await gatherIterator(
      client.runs.stream(thread.thread_id, assistant.assistant_id, {
        command: {
          update: [
            ["keyOne", "value1"],
            ["keyTwo", "value2"],
          ],
        },
        config: globalConfig,
      })
    );
    expect(stream.filter((chunk) => chunk.event === "error")).toEqual([]);

    const state = await client.threads.getState<StateSchema>(thread.thread_id);
    expect(state.values).toMatchObject({ keyOne: "value1", keyTwo: "value2" });
  });
});

it("stream debug checkpoint", async () => {
  const assistant = await client.assistants.create({ graphId: "weather" });
  const thread = await client.threads.create();

  const input = {
    messages: [{ role: "human", content: "What's the weather in SF?" }],
  };

  const runStream = client.runs.stream(
    thread.thread_id,
    assistant.assistant_id,
    {
      input,
      streamMode: "debug",
    }
  );

  const stream = [];
  for await (const chunk of runStream) {
    if (chunk.event === "debug" && (chunk.data as any).type === "checkpoint") {
      stream.push((chunk.data as any).payload);
    }
  }

  const history = (
    await client.threads.getHistory(thread.thread_id, { limit: stream.length })
  ).reverse();

  expect(
    stream.map((i: any) => ({
      step: i.metadata?.step,
      checkpoint: i.checkpoint,
      parent_checkpoint: i.parent_checkpoint,
    }))
  ).toEqual(
    history.map((i) => ({
      step: i.metadata?.step,
      checkpoint: i.checkpoint,
      parent_checkpoint: i.parent_checkpoint,
    }))
  );
});

it("continue after interrupt must have checkpoint present", async () => {
  const assistant = await client.assistants.create({ graphId: "weather" });
  const thread = await client.threads.create();

  const input = {
    messages: [{ role: "human", content: "What's weather in SF?" }],
  };

  let stream = await gatherIterator(
    client.runs.stream(thread.thread_id, assistant.assistant_id, {
      input,
      streamMode: "debug",
      interruptBefore: ["router_node"],
    })
  );

  const initialStream = stream
    .filter(
      (i) => i.event === "debug" && (i.data as any)?.type === "checkpoint"
    )
    .map((i) => (i.data as any)?.payload);

  const history = (await client.threads.getHistory(thread.thread_id)).reverse();
  const checkpoint = history[history.length - 1].checkpoint;

  // Continue the run from the checkpoint
  stream = await gatherIterator(
    client.runs.stream(thread.thread_id, assistant.assistant_id, {
      streamMode: "debug",
      checkpoint,
    })
  );

  const continueHistory = (
    await client.threads.getHistory(thread.thread_id)
  ).reverse();

  const continueStream = stream
    .filter((i) => i.event === "debug" && (i.data as any).type === "checkpoint")
    .map((i) => (i.data as any).payload);

  expect(
    [...initialStream, ...continueStream.slice(1)].map((i: any) => ({
      step: i.metadata?.step,
      checkpoint: i.checkpoint,
      parent_checkpoint: i.parent_checkpoint,
    }))
  ).toEqual(
    continueHistory.map((i) => ({
      step: i.metadata?.step,
      checkpoint: i.checkpoint,
      parent_checkpoint: i.parent_checkpoint,
    }))
  );
});

describe("multitasking", () => {
  // TODO: replace with expect.poll
  const pollRun = async (
    threadId: string,
    runId: string,
    maxIter: number = 600
  ) => {
    let lastStatus:
      | Awaited<ReturnType<typeof client.runs.get>>["status"]
      | null = null;

    let iter = 0;
    while (
      lastStatus == null ||
      lastStatus === "pending" ||
      lastStatus === "running"
    ) {
      const run = await client.runs.get(threadId, runId);
      lastStatus = run.status;

      if (iter >= maxIter) throw new Error("Max iterations reached");
      if (iter > 0) await new Promise((resolve) => setTimeout(resolve, 100));
      iter += 1;
    }
    return lastStatus;
  };

  type AgentState = {
    messages: { content: string }[];
  };

  it("multitasking reject", { timeout: 8_000, retry: 3 }, async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    const thread = await client.threads.create();

    const input = {
      messages: [{ role: "human", content: "foo", id: "initial-message" }],
      sleep: 1,
    };

    // Try background run first
    const run = await client.runs.create(
      thread.thread_id,
      assistant.assistant_id,
      { input, config: globalConfig }
    );

    // Attempt another run that should be rejected
    await expect(() =>
      client.runs.create(thread.thread_id, assistant.assistant_id, {
        input,
        multitaskStrategy: "reject",
        config: globalConfig,
      })
    ).rejects.toThrow();

    const runStatus = await pollRun(thread.thread_id, run.run_id);
    expect(runStatus).toBe("success");
  });

  it("multitasking interrupt", { timeout: 8_000, retry: 3 }, async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    const thread = await client.threads.create();

    // Start first run
    const input1 = {
      messages: [{ role: "human", content: "foo", id: "initial-message-1" }],
      sleep: 2,
    };
    const run1 = await client.runs.create(
      thread.thread_id,
      assistant.assistant_id,
      { input: input1, config: globalConfig }
    );

    // Start second run that should interrupt first
    const input2 = {
      messages: [{ role: "human", content: "bar", id: "initial-message-2" }],
      sleep: 0,
    };
    const run2 = await client.runs.create(
      thread.thread_id,
      assistant.assistant_id,
      {
        input: input2,
        multitaskStrategy: "interrupt",
        config: globalConfig,
      }
    );

    const run1Status = await pollRun(thread.thread_id, run1.run_id);
    expect(run1Status).toBe("interrupted");

    const run2Status = await pollRun(thread.thread_id, run2.run_id);
    expect(run2Status).toBe("success");

    const state = await client.threads.getState<AgentState>(thread.thread_id);

    if (state.values.messages.length === 4) {
      expect(state.values.messages[0].content).toBe("bar");
    } else {
      // x in <5, 8>
      expect(state.values.messages.length).toBeGreaterThanOrEqual(5);
      expect(state.values.messages.length).toBeLessThanOrEqual(8);
      expect(state.values.messages.at(0)?.content).toBe("foo");
    }
  });

  it("multitasking rollback", { timeout: 8_000 }, async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    const thread = await client.threads.create();

    const input1 = {
      messages: [{ role: "human", content: "foo", id: "initial-message-1" }],
      sleep: 4,
    };
    const run1 = await client.runs.create(
      thread.thread_id,
      assistant.assistant_id,
      { input: input1, config: globalConfig }
    );

    await expect
      .poll(
        async () => {
          const state = await client.threads.getState<AgentState>(
            thread.thread_id
          );
          return state.values.messages?.map((message) => message.content);
        },
        { timeout: 5_000 }
      )
      .toEqual(["foo"]);
    const run1Stream = client.runs.joinStream(thread.thread_id, run1.run_id, {
      lastEventId: "-1",
    });
    const first = await run1Stream.next();
    const run1Events = gatherIterator(run1Stream);

    const input2 = {
      messages: [{ role: "human", content: "bar", id: "initial-message-2" }],
    };
    const run2 = await client.runs.create(
      thread.thread_id,
      assistant.assistant_id,
      { input: input2, multitaskStrategy: "rollback", config: globalConfig }
    );

    expect(await pollRun(thread.thread_id, run2.run_id)).toBe("success");
    await expect(
      client.runs.get(thread.thread_id, run1.run_id)
    ).rejects.toThrow("HTTP 404: Run not found");
    expect(first.value?.event).toBe("metadata");
    expect((await run1Events).map((event) => event.event)).toEqual(["values"]);

    const history = await client.threads.getHistory(thread.thread_id);
    expect(new Set(history.map((state) => state.metadata?.run_id))).toEqual(
      new Set([run2.run_id])
    );

    const state = await client.threads.getState<AgentState>(thread.thread_id);
    expect(state.values.messages.map((message) => message.content)).toEqual([
      "bar",
      "begin",
      "tool_call__begin",
      "end",
    ]);
    expect((await client.threads.get(thread.thread_id)).status).toBe("idle");
  });

  it("multitasking defaults to enqueue", { timeout: 8_000 }, async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    const thread = await client.threads.create();
    const first = await client.runs.create(
      thread.thread_id,
      assistant.assistant_id,
      {
        input: { messages: [{ role: "human", content: "foo" }], sleep: 2 },
        config: globalConfig,
      }
    );
    const second = await client.runs.create(
      thread.thread_id,
      assistant.assistant_id,
      {
        input: { messages: [{ role: "human", content: "bar" }], sleep: 0 },
        config: globalConfig,
      }
    );

    expect(await pollRun(thread.thread_id, first.run_id)).toBe("success");
    expect(await pollRun(thread.thread_id, second.run_id)).toBe("success");
  });

  it("multitasking enqueue", { timeout: 8_000, retry: 3 }, async () => {
    const assistant = await client.assistants.create({ graphId: "agent" });
    const thread = await client.threads.create();

    // Start first run
    const input1 = {
      messages: [{ role: "human", content: "foo", id: "initial-message-1" }],
      sleep: 2,
    };
    const run1 = await client.runs.create(
      thread.thread_id,
      assistant.assistant_id,
      { input: input1, config: globalConfig }
    );

    // Start second run that should be enqueued
    const input2 = {
      messages: [{ role: "human", content: "bar", id: "initial-message-2" }],
      sleep: 0,
    };
    const run2 = await client.runs.create(
      thread.thread_id,
      assistant.assistant_id,
      {
        input: input2,
        multitaskStrategy: "enqueue",
        config: globalConfig,
      }
    );

    const run1Status = await pollRun(thread.thread_id, run1.run_id);
    expect(run1Status).toBe("success");

    const run2Status = await pollRun(thread.thread_id, run2.run_id);
    expect(run2Status).toBe("success");

    const state = await client.threads.getState<AgentState>(thread.thread_id);

    expect(state.values.messages.length).toBe(8);
    expect(state.values.messages.at(0)?.content).toBe("foo");
    expect(state.values.messages.at(-4)?.content).toBe("bar");
  });
});

describe("RemoteGraph", () => {
  it.concurrent("stream values", async () => {
    const graph = new RemoteGraph({
      graphId: "agent",
      client,
      config: globalConfig,
    });
    const stream = await graph.stream(
      { messages: [{ type: "human", content: "foo", id: "initial-message" }] },
      { streamMode: "values", ...globalConfig }
    );

    const chunks = await gatherIterator(stream);
    expect(chunks).toMatchObject([
      { messages: [{ content: "foo" }] },
      { messages: [{ content: "foo" }, { content: "begin" }] },
      {
        messages: [
          { content: "foo" },
          { content: "begin" },
          { content: "tool_call__begin" },
        ],
      },
      {
        messages: [
          { content: "foo" },
          { content: "begin" },
          { content: "tool_call__begin" },
          { content: "end" },
        ],
      },
    ]);
  });
});

it("batch update state", async () => {
  const assistant = await client.assistants.create({ graphId: "agent" });
  const thread = await client.threads.create();
  const input = { messages: [{ role: "human", content: "foo" }] };

  const stream = await gatherIterator(
    client.runs.stream(thread.thread_id, assistant.assistant_id, {
      input,
      config: globalConfig,
      streamMode: ["updates"],
    })
  );

  const history = await client.threads.getHistory(thread.thread_id);
  const clone = await client.threads.create({
    graphId: "agent",
    supersteps: [
      // first checkpoint
      { updates: [{ asNode: "__input__", values: history.at(-2)?.values }] },

      // second checkpoint
      { updates: [{ asNode: "__start__", values: history.at(-2)?.values }] },

      // checkpoints created by update
      ...stream
        .filter((i) => i.event === "updates")
        .map(({ data }) => ({
          updates: Object.entries(data).map(([asNode, values]) => ({
            asNode,
            values,
          })),
        })),
    ],
  });

  const newHistory = await client.threads.getHistory(clone.thread_id);

  expect
    .soft(newHistory.map(({ next, values }) => ({ next, values })))
    .toMatchObject(history.map(({ next, values }) => ({ next, values })));
});

it("dynamic graph", async () => {
  const defaultAssistant = await client.assistants.create({
    graphId: "dynamic",
  });

  let updates = await gatherIterator(
    client.runs.stream(null, defaultAssistant.assistant_id, {
      input: { messages: ["input"] },
      streamMode: ["updates"],
    })
  );

  expect
    .soft(
      updates
        .filter((i) => i.event === "updates")
        .flatMap((i) => Object.keys(i.data))
    )
    .toEqual(expect.arrayContaining(["default"]));

  updates = await gatherIterator(
    client.runs.stream(null, defaultAssistant.assistant_id, {
      input: { messages: ["input"] },
      config: { configurable: { nodeName: "runtime" } },
      streamMode: ["updates"],
    })
  );

  expect
    .soft(
      updates
        .filter((i) => i.event === "updates")
        .flatMap((i) => Object.keys(i.data))
    )
    .toEqual(expect.arrayContaining(["runtime"]));

  const configAssistant = await client.assistants.create({
    graphId: "dynamic",
    config: { configurable: { nodeName: "assistant" } },
  });

  let thread = await client.threads.create({ graphId: "dynamic" });
  updates = await gatherIterator(
    client.runs.stream(thread.thread_id, configAssistant.assistant_id, {
      input: { messages: ["input"], configurable: { nodeName: "assistant" } },
      streamMode: ["updates"],
    })
  );

  expect
    .soft(
      updates
        .filter((i) => i.event === "updates")
        .flatMap((i) => Object.keys(i.data))
    )
    .toEqual(expect.arrayContaining(["assistant"]));

  thread = await client.threads.get(thread.thread_id);

  // check if we are properly recreating the graph with the
  // stored configuration inside a thread
  await client.threads.updateState(thread.thread_id, {
    values: { messages: "update" },
    asNode: "assistant",
  });

  const state = await client.threads.getState(thread.thread_id);
  expect(state.values.messages).toEqual(["input", "assistant", "update"]);
});

it("generative ui", async () => {
  const ui = await client["~ui"].getComponent(
    "agent-alias",
    "weather-component"
  );
  expect(ui).toContain(
    `<script src="http://localhost:2024/ui/agent-alias/entrypoint.js" onload='__LGUI_agent_alias.render("weather-component", "{{shadowRootId}}")'></script>`
  );

  const match = /src="(?<src>[^"]+)"/.exec(ui);
  const jsFile = match?.groups?.src;
  if (!jsFile) throw new Error("No JS file found");

  // Used to manually pass runtime dependencies
  const js = await fetch(jsFile).then((a) => a.text());
  expect(js).contains(`globalThis[Symbol.for("LGUI_REQUIRE")]`);

  await expect(() =>
    client["~ui"].getComponent("non-existent", "none")
  ).rejects.toThrow();
});

it("custom routes", async () => {
  const fetcher = async (...args: Parameters<typeof fetch>) => {
    const res = await fetch(...args);
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return { json: await res.json(), headers: res.headers };
  };

  let res = await fetcher(new URL("/custom/my-route?aCoolParam=13", API_URL), {
    headers: { "x-custom-input": "hey" },
  });
  expect(res.json).toEqual({ foo: "bar" });
  expect(res.headers.get("x-custom-output")).toEqual("hey");
  expect(res.headers.get("x-js-middleware")).toEqual("true");

  res = await fetcher(new URL("/runs/afakeroute", API_URL));
  expect(res.json).toEqual({ foo: "afakeroute" });

  await expect(() =>
    fetcher(new URL("/does/not/exist", API_URL))
  ).rejects.toThrow("404");

  await expect(() =>
    fetcher(new URL("/custom/error", API_URL))
  ).rejects.toThrow("400");

  if (!IS_MEMORY) {
    await expect(() =>
      fetcher(new URL("/__langgraph_check", API_URL), { method: "OPTIONS" })
    ).rejects.toThrow("404");
  }

  const stream = await fetch(new URL("/custom/streaming", API_URL));
  const reader = stream.body?.getReader();
  if (!reader) throw new Error("No reader");

  const chunks: string[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(new TextDecoder().decode(value));
  }

  expect(chunks.length).toBeGreaterThanOrEqual(4); // Must actually stream
  expect(chunks.join("")).toEqual("Count: 0\nCount: 1\nCount: 2\nCount: 3\n");

  const thread = await client.threads.create();
  await client.runs.wait(thread.thread_id, "agent_simple", {
    input: { messages: [{ role: "human", content: "foo" }] },
    webhook: "/custom/webhook",
  });

  await expect
    .poll(() => fetcher(new URL("/custom/webhook-payload", API_URL)), {
      interval: 500,
      timeout: 3000,
    })
    .toMatchObject({ json: { status: "success" } });

  // check if custom middleware is applied even for python routes
  res = await fetcher(new URL("/info", API_URL));
  expect(res.headers.get("x-js-middleware")).toEqual("true");

  // ... and if we can intercept a request targeted for Python API
  res = await fetcher(new URL("/info?interrupt", API_URL));
  expect(res.json).toEqual({ status: "interrupted" });
});

it("custom routes - mutate request body", async () => {
  const client = new Client<any>({
    apiUrl: API_URL,
    defaultHeaders: {
      "x-configurable-header": "extra-client",
    },
  });

  const thread = await client.threads.create();
  const res = await client.runs.wait(thread.thread_id, "agent_simple", {
    input: { messages: [{ role: "human", content: "input" }] },
  });

  expect(res).toEqual({
    messages: expect.arrayContaining([
      expect.objectContaining({ content: "end: extra-client" }),
    ]),
  });
});

it("custom routes - langgraph", async () => {
  const fetcher = async (...args: Parameters<typeof fetch>) => {
    const res = await fetch(...args);
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return { json: await res.json(), headers: res.headers };
  };

  const res = await fetcher(new URL("/custom/client", API_URL));
  expect(res.json).toEqual({
    result: {
      messages: expect.arrayContaining([
        expect.objectContaining({ content: "input" }),
      ]),
    },
  });
});

it("resumable streams", { timeout: 10_000 }, async () => {
  const assistant = await client.assistants.create({ graphId: "agent" });
  const thread = await client.threads.create();

  type RunMetadata = { run_id: string; thread_id?: string };

  let onRunCreated: ((params: RunMetadata) => void) | undefined = undefined;
  const waitRun = new Promise<RunMetadata>((r) => (onRunCreated = r));

  const stream = client.runs.stream(thread.thread_id, assistant.assistant_id, {
    input: {
      messages: [{ role: "human", content: "input" }],
      sleep: { steps: 3, ms: 1000 },
    },
    streamResumable: true,
    streamMode: ["values", "custom"],
    config: globalConfig,

    onRunCreated,
  });

  const [join, source] = await Promise.all([
    (async () => {
      const [{ thread_id, run_id }] = await Promise.all([
        waitRun,
        new Promise((resolve) => setTimeout(resolve, 1500)),
      ]);

      return gatherIterator(
        client.runs.joinStream(thread_id, run_id, { lastEventId: "-1" })
      );
    })(),

    gatherIterator(stream),
  ]);

  expect(join).toEqual(source);
});

it("tasks / checkpoints stream mode", async () => {
  const assistant = await client.assistants.create({ graphId: "agent" });
  const thread = await client.threads.create();

  const stream = assertEnded(
    await gatherIterator(
      client.runs.stream(thread.thread_id, assistant.assistant_id, {
        input: { messages: [{ role: "human", content: "input" }] },
        streamMode: ["tasks", "checkpoints"],
        config: globalConfig,
      })
    ),
    "success"
  );

  expect(stream).toMatchObject([
    {
      event: "metadata",
      data: { run_id: expect.any(String) },
    },
    {
      event: "checkpoints",
      data: {
        values: { messages: [] },
        metadata: { source: "input", step: -1 },
        next: ["__start__"],
      },
    },
    {
      event: "checkpoints",
      data: {
        values: { messages: [{ content: "input", type: "human" }] },
        metadata: { source: "loop", step: 0 },
        next: ["agent"],
      },
    },
    {
      event: "tasks",
      data: {
        name: "agent",
        input: { messages: [{ content: "input", type: "human" }] },
        triggers: ["branch:to:agent"],
        interrupts: [],
      },
    },
    {
      event: "tasks",
      data: {
        name: "agent",
        result: {
          messages: [expect.objectContaining({ content: "begin", type: "ai" })],
        },
        interrupts: [],
      },
    },
    {
      event: "checkpoints",
      data: {
        values: {
          messages: [
            { content: "input", type: "human" },
            { content: "begin", type: "ai" },
          ],
        },
        metadata: { source: "loop", step: 1 },
        next: ["tool"],
      },
    },
    {
      event: "tasks",
      data: {
        name: "tool",
        input: {
          messages: [
            { content: "input", type: "human" },
            { content: "begin", type: "ai" },
          ],
        },
        triggers: ["branch:to:tool"],
        interrupts: [],
      },
    },
    {
      event: "tasks",
      data: {
        name: "tool",
        result: {
          messages: [
            expect.objectContaining({
              content: "tool_call__begin",
              tool_call_id: "tool_call_id",
              type: "tool",
            }),
          ],
        },
        interrupts: [],
      },
    },
    {
      event: "checkpoints",
      data: {
        values: {
          messages: [
            { content: "input", type: "human" },
            { content: "begin", type: "ai" },
            {
              content: "tool_call__begin",
              tool_call_id: "tool_call_id",
              type: "tool",
            },
          ],
        },
        metadata: { source: "loop", step: 2 },
        next: ["agent"],
      },
    },
    {
      event: "tasks",
      data: {
        name: "agent",
        input: {
          messages: [
            { content: "input", type: "human" },
            { content: "begin", type: "ai" },
            {
              content: "tool_call__begin",
              tool_call_id: "tool_call_id",
              type: "tool",
            },
          ],
        },
        triggers: ["branch:to:agent"],
        interrupts: [],
      },
    },
    {
      event: "tasks",
      data: {
        name: "agent",
        result: {
          messages: [expect.objectContaining({ content: "end", type: "ai" })],
        },
        interrupts: [],
      },
    },
    {
      event: "checkpoints",
      data: {
        values: {
          messages: [
            { content: "input", type: "human" },
            { content: "begin", type: "ai" },
            {
              content: "tool_call__begin",
              tool_call_id: "tool_call_id",
              type: "tool",
            },
            { content: "end", type: "ai" },
          ],
        },
        metadata: { source: "loop", step: 3 },
        next: [],
      },
    },
  ]);
});

describe("runtime API", () => {
  it("simple", async () => {
    const assistant = await client.assistants.create({
      graphId: "simple_runtime",
    });
    const thread = await client.threads.create();

    const onRunCreated = vi.fn();

    expect(
      await client.runs.wait(thread.thread_id, assistant.assistant_id, {
        input: { messages: [{ role: "human", content: "input" }] },
        context: { model: "openai" },
        onRunCreated,
      })
    ).toEqual({ model: "openai" });

    expect(onRunCreated).toHaveBeenCalledTimes(1);
  });

  it("schema", async () => {
    const assistant = await client.assistants.create({
      graphId: "simple_runtime",
    });

    const schema = await client.assistants.getSchemas(assistant.assistant_id);

    // From JS PoV `configSchema` and `contextSchema` are indistinguishable,
    // thus we populate both fields.
    expect.soft(schema).toMatchObject({
      config_schema: {
        type: "object",
        properties: {
          model: { type: "string", enum: ["anthropic", "openai", "unknown"] },
        },
      },
      context_schema: {
        type: "object",
        properties: {
          model: { type: "string", enum: ["anthropic", "openai", "unknown"] },
        },
      },
    });
  });

  it("assistant crud", async () => {
    const assistant = await client.assistants.create({
      graphId: "simple_runtime",
      context: { model: "anthropic" },
    });

    const onRunCreated = vi.fn();
    expect(
      await client.runs.wait(null, assistant.assistant_id, {
        input: { messages: [{ role: "human", content: "input" }] },
        onRunCreated,
      })
    ).toEqual({ model: "anthropic" });
    expect(onRunCreated).toHaveBeenCalledTimes(1);

    // patch to say openai
    await client.assistants.update(assistant.assistant_id, {
      context: { model: "openai" },
    });

    expect(
      await client.runs.wait(null, assistant.assistant_id, {
        input: { messages: [{ role: "human", content: "input" }] },
        onRunCreated,
      })
    ).toEqual({ model: "openai" });
    expect(onRunCreated).toHaveBeenCalledTimes(2);
  });

  it("default from env", async () => {
    const onRunCreated = vi.fn();
    expect(
      await client.runs.wait(null, "simple_runtime", {
        input: { messages: [{ role: "human", content: "input" }] },
        onRunCreated,
      })
    ).toEqual({ model: "unknown" });
    expect(onRunCreated).toHaveBeenCalledTimes(1);
  });
});

describe("graph factory config", () => {
  it("merges assistant defaults and current run context before the factory", async () => {
    const assistant = await client.assistants.create({
      graphId: "factory_context",
      context: { tenant: "default", region: "west" },
      config: { configurable: { legacy: "kept" } },
    });
    const thread = await client.threads.create();
    for (const tenant of ["first", "second"]) {
      const context = { tenant, region: "west" };
      expect(
        await client.runs.wait(thread.thread_id, assistant.assistant_id, {
          input: {},
          context: { tenant },
        })
      ).toMatchObject({
        factoryContext: context,
        nodeContext: context,
        accessContext: "threads.create_run",
        legacy: "kept",
      });
    }
  });

  it("rebuilds the factory with the resume run context", async () => {
    const thread = await client.threads.create();
    const first = await client.runs.wait(thread.thread_id, "factory_context", {
      input: {},
      context: { tenant: "before", interrupt: true },
    });
    expect(first.__interrupt__).toHaveLength(1);
    const context = { tenant: "after", interrupt: true };
    expect(
      await client.runs.wait(thread.thread_id, "factory_context", {
        command: { resume: "continue" },
        context,
      })
    ).toMatchObject({
      factoryContext: context,
      nodeContext: context,
      answer: "continue",
    });
  });

  it("keeps concurrent run contexts separate", async () => {
    const results = await Promise.all(
      ["alpha", "beta"].map((tenant) =>
        client.runs.wait(null, "factory_context", {
          input: {},
          context: { tenant },
        })
      )
    );
    expect(results.map((result) => result.factoryContext)).toEqual([
      { tenant: "alpha" },
      { tenant: "beta" },
    ]);
  });

  it("distinguishes empty execution context from inspection and state operations", async () => {
    const assistant = await client.assistants.create({
      graphId: "factory_context",
      context: { reject: true },
    });
    await client.assistants.getSchemas(assistant.assistant_id);
    await client.assistants.getGraph(assistant.assistant_id);
    await client.assistants.getSubgraphs(assistant.assistant_id);

    const thread = await client.threads.create();
    expect(
      await client.runs.wait(thread.thread_id, "factory_context", { input: {} })
    ).toMatchObject({
      factoryContext: {},
      accessContext: "threads.create_run",
    });
    await client.threads.getState(thread.thread_id);
    await client.threads.getHistory(thread.thread_id);
    await client.threads.updateState(thread.thread_id, {
      values: { answer: "edited" },
    });
    expect(
      (await client.threads.getState(thread.thread_id)).values
    ).toMatchObject({ answer: "edited" });
  });

  it("marks bulk state updates as threads.update", async () => {
    const thread = await client.threads.create({
      graphId: "factory_context",
      supersteps: [
        { updates: [{ values: { answer: "bulk" }, asNode: "capture" }] },
      ],
    });
    expect(
      (await client.threads.getState(thread.thread_id)).values
    ).toMatchObject({ answer: "bulk" });
  });

  it("reports a factory context error before executing nodes", async () => {
    expect(
      await client.runs.wait(null, "factory_context", {
        input: {},
        context: { reject: true },
        raiseError: false,
      })
    ).toMatchObject({
      __error__: {
        message: expect.stringContaining("Factory rejected context"),
      },
    });
  });
});

describe("subagent lifecycle", () => {
  type LifecycleData = {
    event: string;
    namespace: string[];
    tool_call_id?: string;
    error?: unknown;
  };
  const lifecycleOf = (chunks: { event: string; data: unknown }[]) =>
    chunks.filter((c) => c.event.startsWith("lifecycle|"));

  it("is reported in /info", async () => {
    const res = await fetch(new URL("/info", API_URL));
    expect((await res.json()).flags.stream_lifecycle).toBe(true);
  });

  it.concurrent.each([false, true])(
    "sends started and completed per subagent, with stream_subgraphs %s",
    async (streamSubgraphs) => {
      const thread = await client.threads.create();
      const chunks = await gatherIterator(
        client.runs.stream(thread.thread_id, "subagents", {
          input: { results: [] },
          streamMode: ["values", "lifecycle"] as any,
          streamSubgraphs,
        })
      );

      const byCall: Record<string, string[]> = {};
      for (const chunk of lifecycleOf(chunks)) {
        const data = chunk.data as LifecycleData;
        expect(chunk.event).toBe(`lifecycle|${data.namespace.join("|")}`);
        (byCall[data.tool_call_id ?? ""] ??= []).push(data.event);
      }
      expect(byCall).toEqual({
        call_weather: ["started", "completed"],
        call_news: ["started", "completed"],
      });
    }
  );

  it.concurrent.each([false, true])(
    "a failing subagent ends failed with its error, with stream_subgraphs %s",
    async (streamSubgraphs) => {
      const thread = await client.threads.create();
      const chunks = await gatherIterator(
        client.runs.stream(thread.thread_id, "subagents", {
          input: { results: [], topics: ["fail"] },
          streamMode: ["lifecycle"] as any,
          streamSubgraphs,
        })
      );

      expect(lifecycleOf(chunks).map((c) => c.data)).toEqual([
        expect.objectContaining({
          event: "started",
          tool_call_id: "call_fail",
        }),
        expect.objectContaining({
          event: "failed",
          tool_call_id: "call_fail",
          error: { error: "Error", message: "connect to db://admin:hunter2" },
        }),
      ]);
    }
  );

  it.concurrent(
    "a subagent that asks for approval is interrupted, then starts again",
    async () => {
      const thread = await client.threads.create();
      const eventsOf = (chunks: { event: string; data: unknown }[]) =>
        lifecycleOf(chunks)
          .map((c) => {
            const data = c.data as LifecycleData;
            return `${data.tool_call_id} ${data.event}`;
          })
          .sort();

      const paused = eventsOf(
        await gatherIterator(
          client.runs.stream(thread.thread_id, "subagents", {
            input: { results: [], topics: ["weather"], askApproval: true },
            streamMode: ["lifecycle"] as any,
          })
        )
      );
      const resumed = eventsOf(
        await gatherIterator(
          client.runs.stream(thread.thread_id, "subagents", {
            command: { resume: "yes" },
            streamMode: ["lifecycle"] as any,
          })
        )
      );

      expect(paused).toEqual([
        "call_weather interrupted",
        "call_weather started",
      ]);
      expect(resumed).toEqual([
        "call_weather completed",
        "call_weather started",
      ]);
    }
  );

  it.concurrent.each([
    [false, ["started", "failed", "started", "completed"]],
    [true, ["started", "completed"]],
  ])(
    "a retried subagent ends completed, with stream_subgraphs %s",
    async (streamSubgraphs, expected) => {
      const thread = await client.threads.create();
      const lifecycle = lifecycleOf(
        await gatherIterator(
          client.runs.stream(thread.thread_id, "subagents", {
            input: { results: [], topics: ["flaky"] },
            streamMode: ["lifecycle"] as any,
            streamSubgraphs,
          })
        )
      );

      expect(lifecycle.map((c) => (c.data as LifecycleData).event)).toEqual(
        expected
      );
      expect(new Set(lifecycle.map((c) => c.event)).size).toBe(1);
    }
  );
});

describe("namespace filter", () => {
  type StreamEvent = { id?: string; event: string; data: any };

  const SUBAGENTS_RUN = {
    assistant_id: "subagents",
    input: { results: [] },
    stream_mode: ["values", "lifecycle"],
    stream_subgraphs: true,
  };

  const withNamespaces = (path: string, namespaces: string[] = []) => {
    const url = new URL(path, API_URL);
    for (const namespace of namespaces) {
      url.searchParams.append("namespace", namespace);
    }
    return url;
  };

  const postStream = (
    path: string,
    namespaces?: string[],
    body: Record<string, unknown> = SUBAGENTS_RUN
  ) =>
    fetch(withNamespaces(path, namespaces), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  const joinStream = (path: string, namespaces?: string[]) =>
    fetch(withNamespaces(path, namespaces), {
      headers: { "Last-Event-ID": "-1" },
    });

  const eventsOf = async (response: Response): Promise<StreamEvent[]> => {
    expect(response.status).toBe(200);
    return (await response.text())
      .split("\n\n")
      .filter((block) => block.trim() !== "")
      .map((block) => {
        const field = (name: string) =>
          block
            .split("\n")
            .filter((line) => line.startsWith(`${name}: `))
            .map((line) => line.slice(name.length + 2));
        return {
          id: field("id")[0],
          event: field("event")[0],
          data: JSON.parse(field("data").join("\n")),
        };
      });
  };

  const kindsOf = (events: StreamEvent[]) =>
    new Set(events.map(({ event }) => event.replace(/:[^|]+/g, "")));

  const EVERY_KIND = new Set([
    "metadata",
    "checkpoints",
    "values",
    "checkpoints|tools",
    "values|tools",
    "lifecycle|tools",
    "end",
  ]);

  const lifecycleByCall = (events: StreamEvent[]) => {
    const byCall: Record<string, string[]> = {};
    for (const { event, data } of events) {
      if (!event.startsWith("lifecycle|")) continue;
      (byCall[data.tool_call_id] ??= []).push(data.event);
    }
    return byCall;
  };

  it("is reported in /info", async () => {
    const res = await fetch(new URL("/info", API_URL));
    expect((await res.json()).flags.stream_namespaces).toBe(true);
  });

  it.concurrent.each([true, false])(
    "a run stream with namespace= sends the root graph and its subagents' lifecycle, and without namespace every event (on a thread: %s)",
    async (onThread) => {
      const path = onThread
        ? `/threads/${(await client.threads.create()).thread_id}/runs/stream`
        : "/runs/stream";

      const [all, root] = await Promise.all([
        postStream(path).then(eventsOf),
        postStream(path, [""]).then(eventsOf),
      ]);

      expect(kindsOf(all)).toEqual(EVERY_KIND);
      expect(kindsOf(root)).toEqual(
        new Set(["metadata", "checkpoints", "values", "lifecycle|tools", "end"])
      );
      expect(lifecycleByCall(root)).toEqual({
        call_weather: ["started", "completed"],
        call_news: ["started", "completed"],
      });
    }
  );

  it.concurrent.each([true, false])(
    "a join with namespace= sends the root graph and its subagents' lifecycle, and with namespace=tools:<id> that subagent alone (on a thread: %s)",
    async (onThread) => {
      const thread = onThread ? await client.threads.create() : undefined;
      const run = await client.runs.create(
        thread?.thread_id ?? null,
        "subagents",
        {
          input: { results: [] },
          streamMode: ["values", "lifecycle"],
          streamSubgraphs: true,
          onCompletion: "keep",
        }
      );
      const path = thread
        ? `/threads/${thread.thread_id}/runs/${run.run_id}/stream`
        : `/runs/${run.run_id}/stream`;

      const all = await eventsOf(await joinStream(path));
      expect(kindsOf(all)).toEqual(EVERY_KIND);
      const weather = all
        .find(
          ({ event, data }) =>
            event.startsWith("lifecycle|") &&
            data.tool_call_id === "call_weather"
        )!
        .data.namespace.join("|");

      const [root, subagent] = await Promise.all([
        joinStream(path, [""]).then(eventsOf),
        joinStream(path, [weather]).then(eventsOf),
      ]);

      expect(root).toEqual(
        all.filter(
          ({ event }) => !event.includes("|") || event.startsWith("lifecycle|")
        )
      );
      expect(subagent).toEqual(
        all.filter(({ event }) =>
          [
            "metadata",
            `checkpoints|${weather}`,
            `values|${weather}`,
            "end",
          ].includes(event)
        )
      );
      expect(subagent.some(({ event }) => event === `values|${weather}`)).toBe(
        true
      );
    }
  );

  it.concurrent.for([
    { name: "a||b", namespaces: ["a||b"] },
    { name: "tools:a|", namespaces: ["tools:a|"] },
    { name: "|a", namespaces: ["|a"] },
    {
      name: "33 distinct values",
      namespaces: Array.from({ length: 33 }, (_, i) => `tools:${i}`),
    },
  ])(
    "refuses namespace $name with a 400 on every run stream route, before a run is created",
    async ({ namespaces }) => {
      const thread = await client.threads.create();
      const marker = randomUUID();
      const body = {
        ...SUBAGENTS_RUN,
        metadata: { marker },
        on_completion: "keep",
      };

      const statuses = await Promise.all(
        [
          postStream(
            `/threads/${thread.thread_id}/runs/stream`,
            namespaces,
            body
          ),
          postStream("/runs/stream", namespaces, body),
          joinStream(
            `/threads/${thread.thread_id}/runs/${randomUUID()}/stream`,
            namespaces
          ),
          joinStream(`/runs/${randomUUID()}/stream`, namespaces),
        ].map(async (request) => {
          const response = await request;
          await response.body?.cancel();
          return response.status;
        })
      );

      expect(statuses).toEqual([400, 400, 400, 400]);
      expect(await client.runs.list(thread.thread_id)).toEqual([]);
      expect(await client.threads.search({ metadata: { marker } })).toEqual([]);
    }
  );

  it.concurrent("accepts 32 distinct namespaces however often each repeats", async () => {
    const namespaces = Array.from({ length: 32 }, (_, i) => `tools:${i}`);
    const response = await joinStream(`/runs/${randomUUID()}/stream`, [
      ...namespaces,
      ...namespaces,
    ]);
    await response.body?.cancel();
    expect(response.status).toBe(200);
  });
});
