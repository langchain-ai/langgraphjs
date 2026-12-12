import { Client } from "@langchain/langgraph-sdk";
import { afterAll, beforeAll, expect, it, describe } from "vitest";
import { gatherIterator, truncate } from "./utils.mjs";
import { SignJWT } from "jose";
import waitPort from "wait-port";
import { type ChildProcess, spawn } from "node:child_process";
import { isAuthMatching, type AuthFilters } from "../src/auth/index.mjs";

const API_URL = "http://localhost:2025";
const config = { configurable: { user_id: "123" } };
let server: ChildProcess | undefined;

const SECRET_KEY = new TextEncoder().encode(
  "09d25e094faa6ca2556c818166b7a9563b93f7099f6f0f4caa6cf63b88e8d3e7"
);
const ALGORITHM = "HS256";

const createJwtClient = async (sub: string, scopes: string[] = []) => {
  const accessToken = await new SignJWT({ sub, scopes })
    .setProtectedHeader({ alg: ALGORITHM })
    .setIssuedAt()
    .setExpirationTime("10s")
    .sign(SECRET_KEY);
  return new Client({
    apiUrl: API_URL,
    defaultHeaders: { Authorization: `Bearer ${accessToken}` },
  });
};

beforeAll(async () => {
  if (process.env.CI) {
    server = spawn(
      "tsx",
      ["./tests/utils.server.mts", "-c", "./graphs/langgraph.auth.json"],
      {
        stdio: "overlapped",
        env: { ...process.env, PORT: "2025" },
        shell: true,
      }
    );

    server.stdout?.on("data", (data) => console.log(data.toString().trimEnd()));
    server.stderr?.on("data", (data) => console.log(data.toString().trimEnd()));

    await waitPort({ port: 2025, timeout: 30_000 });
  }

  await truncate(API_URL, "all");
}, 60_000);

afterAll(() => server?.kill("SIGTERM"));

it.skipIf(process.version.startsWith("v18."))(
  "unauthenticated user",
  async () => {
    const client = await createJwtClient("wfh", ["me"]);
    await expect(
      client.assistants.create({ graphId: "agent" })
    ).rejects.toThrow("HTTP 401");
  }
);

it.skipIf(process.version.startsWith("v18."))(
  "create assistant with forbidden scopes",
  async () => {
    let user = await createJwtClient("johndoe");
    await expect(user.assistants.create({ graphId: "agent" })).rejects.toThrow(
      "HTTP 403"
    );

    user = await createJwtClient("johndoe", ["foo"]);
    await expect(user.assistants.create({ graphId: "agent" })).rejects.toThrow(
      "HTTP 403"
    );

    user = await createJwtClient("johndoe", ["assistants:write"]);
    await user.assistants.create({ graphId: "agent" });

    const fetched = await user.assistants.search({ graphId: "agent" });
    expect(fetched).toHaveLength(1);
    expect(fetched).toMatchObject([{ metadata: { owner: "johndoe" } }]);
  }
);

it.skipIf(process.version.startsWith("v18."))(
  "get thread history from unauthorized user",
  async () => {
    const input = { messages: [{ role: "human", content: "foo" }] };
    const user1 = await createJwtClient("johndoe", ["me", "assistants:write"]);

    await user1.assistants.create({ graphId: "agent" });
    const thread = await user1.threads.create();
    let history = await user1.threads.getHistory(thread.thread_id);
    expect(history).toEqual([]);

    await user1.runs.wait(thread.thread_id, "agent", { input, config });
    history = await user1.threads.getHistory(thread.thread_id);
    expect(history).toHaveLength(5);

    const user2 = await createJwtClient("alice", ["me"]);
    await expect(
      user2.runs.wait(thread.thread_id, "agent", { input, config })
    ).rejects.toThrow("HTTP 404");
  }
);

it.skipIf(process.version.startsWith("v18."))(
  "add run to unauthorized thread",
  async () => {
    const user1 = await createJwtClient("johndoe", ["me"]);
    const thread = await user1.threads.create();

    const input = { messages: [{ role: "human", content: "foo" }] };
    const history = await user1.threads.getHistory(thread.thread_id);
    expect(history).toEqual([]);

    const user2 = await createJwtClient("alice", ["me"]);
    await expect(
      user2.runs.wait(thread.thread_id, "agent", { input, config })
    ).rejects.toThrow("HTTP 404");
  }
);

it.skipIf(process.version.startsWith("v18."))(
  "asssistant access control",
  async () => {
    const owner = await createJwtClient("johndoe", ["assistants:write"]);
    const otherUser = await createJwtClient("alice", ["assistants:write"]);

    const assistant = await owner.assistants.create({ graphId: "agent" });

    // Other user can't update the assistant
    await expect(
      otherUser.assistants.update(assistant.assistant_id, {
        metadata: { foo: "bar" },
      })
    ).rejects.toThrow("HTTP 404");

    // Other user can't delete the assistant
    await expect(
      otherUser.assistants.delete(assistant.assistant_id)
    ).rejects.toThrow("HTTP 404");
  }
);

it.skipIf(process.version.startsWith("v18."))(
  "thread operations auth",
  async () => {
    const owner = await createJwtClient("johndoe", ["me"]);
    const otherUser = await createJwtClient("alice", ["me"]);

    const thread = await owner.threads.create();

    // Other user can't update thread
    await expect(
      otherUser.threads.update(thread.thread_id, { metadata: { foo: "bar" } })
    ).rejects.toThrow("HTTP 404");

    // Other user can't delete thread
    await expect(otherUser.threads.delete(thread.thread_id)).rejects.toThrow(
      "HTTP 404"
    );
  }
);

it.skipIf(process.version.startsWith("v18."))(
  "run streaming auth",
  async () => {
    const owner = await createJwtClient("johndoe", ["me"]);
    const otherUser = await createJwtClient("alice", ["me"]);

    const thread = await owner.threads.create();
    const input = { messages: [{ role: "human", content: "foo" }] };

    const run = await owner.runs.create(thread.thread_id, "agent", {
      input,
      config,
    });

    await expect(
      gatherIterator(otherUser.runs.joinStream(thread.thread_id, run.run_id))
    ).rejects.toThrow("HTTP 404");
  }
);

it.skipIf(process.version.startsWith("v18."))(
  "a thread stream is a 404 for a thread the user can't read or that doesn't exist",
  async () => {
    const owner = await createJwtClient("johndoe", ["me"]);
    const otherUser = await createJwtClient("alice", ["me"]);
    const thread = await owner.threads.create();
    const input = { messages: [{ role: "human", content: "foo" }] };
    await owner.runs.wait(thread.thread_id, "agent", { input, config });

    const firstEvent = async (client: Client, threadId: string) => {
      for await (const event of client.threads.joinStream(threadId, {
        lastEventId: "-",
        streamMode: "lifecycle",
      })) {
        return event;
      }
    };
    expect(await firstEvent(owner, thread.thread_id)).toMatchObject({
      event: "metadata",
    });
    await expect(firstEvent(otherUser, thread.thread_id)).rejects.toThrow(
      "HTTP 404"
    );
    await expect(
      firstEvent(owner, crypto.randomUUID()),
      "a thread that doesn't exist"
    ).rejects.toThrow("HTTP 404");
  }
);

it.skipIf(process.version.startsWith("v18."))("store auth", async () => {
  const userA = await createJwtClient("johndoe", ["me", "assistants:write"]);
  const userB = await createJwtClient("alice", ["me", "assistants:write"]);

  await userA.store.deleteItem(["johndoe"], "key_one");
  await userB.store.deleteItem(["alice"], "key_one");

  const threadA = await userA.threads.create();
  const threadB = await userB.threads.create();

  const input1 = { messages: [{ role: "human", content: "test user A" }] };
  const input2 = { messages: [{ role: "human", content: "test user B" }] };

  await Promise.all([
    userA.runs.wait(threadA.thread_id, "agent_simple", {
      input: input1,
      config,
    }),
    userB.runs.wait(threadB.thread_id, "agent_simple", {
      input: input2,
      config,
    }),
  ]);

  // Test store access control
  await expect(userA.store.getItem(["ALL"], "key_one")).rejects.toThrow(
    "HTTP 403"
  );
  await expect(
    userA.store.putItem(["ALL"], "key_one", { foo: "bar" })
  ).rejects.toThrow("HTTP 403");
  await expect(userA.store.deleteItem(["ALL"], "key_one")).rejects.toThrow(
    "HTTP 403"
  );
  await expect(userA.store.searchItems(["ALL"])).rejects.toThrow("HTTP 403");
  await expect(userA.store.listNamespaces({ prefix: ["ALL"] })).rejects.toThrow(
    "HTTP 403"
  );

  // Test owner can access their own store
  expect(await userA.store.getItem(["johndoe"], "key_one")).toMatchObject({
    value: { text: "test user A" },
  });

  expect(await userA.store.searchItems(["johndoe"])).toMatchObject({
    items: [{ key: "key_one", value: { text: "test user A" } }],
  });

  expect(
    await userA.store.listNamespaces({ prefix: ["johndoe"] })
  ).toMatchObject({ namespaces: [["johndoe"]] });
  expect(await userA.store.searchItems([])).toMatchObject({
    items: [{ key: "key_one", value: { text: "test user A" } }],
  });
  expect(await userA.store.listNamespaces({})).toMatchObject({
    namespaces: [["johndoe"]],
  });

  // Test other user can access their own store
  expect(await userB.store.getItem(["alice"], "key_one")).toMatchObject({
    value: { text: "test user B" },
  });
  expect(await userB.store.searchItems(["alice"])).toMatchObject({
    items: [{ key: "key_one", value: { text: "test user B" } }],
  });
  expect(await userB.store.listNamespaces({ prefix: ["alice"] })).toMatchObject(
    { namespaces: [["alice"]] }
  );
});

it.skipIf(process.version.startsWith("v18."))("run cancellation", async () => {
  const owner = await createJwtClient("johndoe", ["me"]);
  const otherUser = await createJwtClient("alice", ["me"]);

  const thread = await owner.threads.create();
  const input = { messages: [{ role: "human", content: "test" }] };
  const run = await owner.runs.create(thread.thread_id, "agent", {
    input,
    config,
  });

  // Other user can't cancel the run
  await expect(
    otherUser.runs.cancel(thread.thread_id, run.run_id)
  ).rejects.toThrow("HTTP 404");

  // Owner can cancel their own run
  await owner.runs.cancel(thread.thread_id, run.run_id);
});

it.skipIf(process.version.startsWith("v18."))(
  "get assistant ownership",
  async () => {
    const owner = await createJwtClient("johndoe", ["assistants:write"]);
    const otherUser = await createJwtClient("alice", ["assistants:write"]);

    const assistant = await owner.assistants.create({ graphId: "agent" });

    // Owner can get the assistant
    const fetched = await owner.assistants.get(assistant.assistant_id);
    expect(fetched.assistant_id).toBe(assistant.assistant_id);

    // Another user cannot get this assistant
    await expect(
      otherUser.assistants.get(assistant.assistant_id)
    ).rejects.toThrow("HTTP 404");

    // Test invalid assistant IDs
    const nonexistantUuid = crypto.randomUUID();
    await expect(owner.assistants.get(nonexistantUuid)).rejects.toThrow(
      "HTTP 404"
    );
  }
);

it.skipIf(process.version.startsWith("v18."))(
  "get assistant graph",
  async () => {
    const owner = await createJwtClient("johndoe", ["assistants:write"]);
    const otherUser = await createJwtClient("alice", ["assistants:write"]);

    const assistant = await owner.assistants.create({ graphId: "agent" });

    // Owner can get the graph
    const graph = await owner.assistants.getGraph(assistant.assistant_id);
    expect(graph).toBeInstanceOf(Object);
    expect(graph).toHaveProperty("nodes");
    expect(graph).toHaveProperty("edges");

    // Another user can't access the graph
    await expect(
      otherUser.assistants.getGraph(assistant.assistant_id)
    ).rejects.toThrow("HTTP 404");
  }
);

it.skipIf(process.version.startsWith("v18."))(
  "thread state operations",
  async () => {
    const owner = await createJwtClient("johndoe", ["me"]);
    const otherUser = await createJwtClient("alice", ["me"]);

    const thread = await owner.threads.create();
    const input = { messages: [{ type: "human", content: "test" }] };
    const run = await owner.runs.create(thread.thread_id, "agent_simple", {
      input,
      config,
    });
    expect(run.run_id).toBeDefined();
    await owner.runs.join(thread.thread_id, run.run_id);

    // Owner can get and update state
    const state = await owner.threads.getState(thread.thread_id);
    expect(state.values).toMatchObject({
      messages: expect.arrayContaining([
        expect.objectContaining({ type: "human", content: "test" }),
      ]),
    });

    await owner.threads.updateState(thread.thread_id, {
      values: { sleep: 432 },
    });
    const updatedState = await owner.threads.getState(thread.thread_id);
    expect(updatedState.values).toMatchObject({ sleep: 432 });

    // Another user cannot access or modify state
    await expect(otherUser.threads.getState(thread.thread_id)).rejects.toThrow(
      "HTTP 404"
    );
    await expect(
      otherUser.threads.updateState(thread.thread_id, {
        values: { sleep: 432 },
      })
    ).rejects.toThrow("HTTP 404");
  }
);

it.skipIf(process.version.startsWith("v18."))("run operations", async () => {
  const owner = await createJwtClient("johndoe", ["me"]);
  const otherUser = await createJwtClient("alice", ["me"]);

  const thread = await owner.threads.create();
  const input = { messages: [{ role: "human", content: "test" }] };
  const run = await owner.runs.create(thread.thread_id, "agent", {
    input,
    config,
    afterSeconds: 100,
  });
  expect(run.run_id).toBeDefined();

  // Owner can list runs
  const runs = await owner.runs.list(thread.thread_id);
  expect(runs).toMatchObject(
    expect.arrayContaining([expect.objectContaining({ run_id: run.run_id })])
  );

  // Owner can get specific run
  const runInfo = await owner.runs.get(thread.thread_id, run.run_id);
  expect(runInfo).toMatchObject({ run_id: run.run_id });

  // Another user cannot access runs, cancel or delete a run not owned by them
  await expect(otherUser.runs.list(thread.thread_id)).rejects.toThrow(
    "HTTP 404"
  );
  await expect(
    otherUser.runs.get(thread.thread_id, run.run_id)
  ).rejects.toThrow("HTTP 404");

  await expect(
    otherUser.runs.cancel(thread.thread_id, run.run_id, true)
  ).rejects.toThrow("HTTP 404");

  await expect(
    otherUser.runs.delete(thread.thread_id, run.run_id)
  ).rejects.toThrow("HTTP 404");

  // Owner can cancel run
  await owner.runs.cancel(thread.thread_id, run.run_id, true);

  // Owner can delete run
  await owner.runs.delete(thread.thread_id, run.run_id);
  await expect(owner.runs.get(thread.thread_id, run.run_id)).rejects.toThrow(
    "HTTP 404"
  );
});

it.skipIf(process.version.startsWith("v18."))(
  "create run in other user thread",
  async () => {
    const owner = await createJwtClient("johndoe", ["me"]);
    const otherUser = await createJwtClient("alice", ["me"]);

    const thread = await owner.threads.create();
    const input = {
      messages: [{ role: "human", content: "Unauthorized attempt" }],
    };

    await expect(
      otherUser.runs.create(thread.thread_id, "agent", { input, config })
    ).rejects.toThrow("HTTP 404");
  }
);

it.skipIf(process.version.startsWith("v18."))(
  "list runs other user thread",
  async () => {
    const owner = await createJwtClient("johndoe", ["me"]);
    const otherUser = await createJwtClient("alice", ["me"]);

    const thread = await owner.threads.create();
    const input = { messages: [{ role: "human", content: "Hello" }] };
    const run = await owner.runs.create(thread.thread_id, "agent", {
      input,
      config,
    });

    // Owner can list runs
    const ownerRuns = await owner.runs.list(thread.thread_id);
    expect(ownerRuns.some((r) => r.run_id === run.run_id)).toBe(true);

    // Other user cannot list runs
    await expect(otherUser.runs.list(thread.thread_id)).rejects.toThrow(
      "HTTP 404"
    );
  }
);

it.skipIf(process.version.startsWith("v18."))(
  "get run other user thread",
  async () => {
    const owner = await createJwtClient("johndoe", ["me"]);
    const otherUser = await createJwtClient("alice", ["me"]);

    const thread = await owner.threads.create();
    const run = await owner.runs.create(thread.thread_id, "agent", {
      input: { messages: [{ role: "human", content: "Check run" }] },
      config,
    });

    // Other user attempts to get the run
    await expect(
      otherUser.runs.get(thread.thread_id, run.run_id)
    ).rejects.toThrow("HTTP 404");
  }
);

it.skipIf(process.version.startsWith("v18."))(
  "join run other user thread",
  async () => {
    const owner = await createJwtClient("johndoe", ["me"]);
    const otherUser = await createJwtClient("alice", ["me"]);

    const thread = await owner.threads.create();
    const run = await owner.runs.create(thread.thread_id, "agent", {
      input: { messages: [{ role: "human", content: "Join?" }] },
      config,
    });

    // Other user tries to join the run
    await expect(
      otherUser.runs.join(thread.thread_id, run.run_id)
    ).rejects.toThrow("HTTP 404");
  }
);

it.skipIf(process.version.startsWith("v18."))(
  "wait run other user thread",
  async () => {
    const owner = await createJwtClient("johndoe", ["me"]);
    const otherUser = await createJwtClient("alice", ["me"]);

    const thread = await owner.threads.create();
    const input = { messages: [{ role: "human", content: "Waiting test" }] };
    await owner.runs.create(thread.thread_id, "agent", { input, config });

    // Other user tries to wait on run result
    await expect(
      otherUser.runs.wait(thread.thread_id, "agent", { input, config })
    ).rejects.toThrow("HTTP 404");
  }
);

it.skipIf(process.version.startsWith("v18."))(
  "stream run other user thread",
  async () => {
    const owner = await createJwtClient("johndoe", ["me"]);
    const otherUser = await createJwtClient("alice", ["me"]);

    const thread = await owner.threads.create();
    const run = await owner.runs.create(thread.thread_id, "agent", {
      input: { messages: [{ role: "human", content: "Stream me" }] },
      config,
    });

    // Other user tries to join_stream
    await expect(
      gatherIterator(otherUser.runs.joinStream(thread.thread_id, run.run_id))
    ).rejects.toThrow("HTTP 404");
  }
);

it.skipIf(process.version.startsWith("v18."))(
  "join stream other user run",
  async () => {
    const owner = await createJwtClient("johndoe", ["me"]);
    const otherUser = await createJwtClient("alice", ["me"]);

    const thread = await owner.threads.create();
    const run = await owner.runs.create(thread.thread_id, "agent", {
      input: { messages: [{ role: "human", content: "Join me" }] },
      config,
      streamResumable: true,
    });
    const join = (client: Client, threadId: string | null) =>
      gatherIterator(
        client.runs.joinStream(threadId, run.run_id, { lastEventId: "-1" })
      );

    const events = await join(owner, thread.thread_id);
    expect(events.map((i) => i.event)).toContain("values");

    const otherThread = await otherUser.threads.create();
    const ownerOtherThread = await owner.threads.create();
    await expect(
      join(otherUser, otherThread.thread_id),
      "through own thread"
    ).rejects.toThrow("HTTP 404");
    await expect(
      join(otherUser, thread.thread_id),
      "through the run's thread"
    ).rejects.toThrow("HTTP 404");
    await expect(
      join(otherUser, ownerOtherThread.thread_id),
      "through another thread of the owner"
    ).rejects.toThrow("HTTP 404");
    await expect(
      join(otherUser, crypto.randomUUID()),
      "through a missing thread"
    ).rejects.toThrow("HTTP 404");
    expect(await join(otherUser, null), "by run id").toEqual([]);
    expect(await join(owner, null), "owner by run id").toEqual(events);
  }
);

it.skipIf(process.version.startsWith("v18."))(
  "cancel run other user thread",
  async () => {
    const owner = await createJwtClient("johndoe", ["me"]);
    const otherUser = await createJwtClient("alice", ["me"]);

    const thread = await owner.threads.create();
    const run = await owner.runs.create(thread.thread_id, "agent", {
      input: { messages: [{ role: "human", content: "Cancel test" }] },
      config,
      afterSeconds: 100,
    });

    await expect(
      otherUser.runs.cancel(thread.thread_id, run.run_id)
    ).rejects.toThrow("HTTP 404");

    await owner.runs.cancel(thread.thread_id, run.run_id);
  }
);

it.skipIf(process.version.startsWith("v18."))(
  "delete run other user thread",
  async () => {
    const owner = await createJwtClient("johndoe", ["me"]);
    const otherUser = await createJwtClient("alice", ["me"]);

    const thread = await owner.threads.create();
    const run = await owner.runs.create(thread.thread_id, "agent", {
      input: { messages: [{ role: "human", content: "Delete me" }] },
      config,
      afterSeconds: 100,
    });

    await expect(
      otherUser.runs.delete(thread.thread_id, run.run_id)
    ).rejects.toThrow("HTTP 404");

    await owner.runs.cancel(thread.thread_id, run.run_id);
  }
);

it.skipIf(process.version.startsWith("v18."))(
  "update thread state other user",
  async () => {
    const owner = await createJwtClient("johndoe", ["me"]);
    const otherUser = await createJwtClient("alice", ["me"]);

    const thread = await owner.threads.create();
    const newState = { values: { some: "value" } };

    // Other user tries to update state
    await expect(
      otherUser.threads.updateState(thread.thread_id, newState)
    ).rejects.toThrow("HTTP 404");
  }
);

it.skipIf(process.version.startsWith("v18."))(
  "get checkpoint other user",
  async () => {
    const owner = await createJwtClient("johndoe", ["me", "assistants:write"]);
    const otherUser = await createJwtClient("alice", ["me"]);

    await owner.assistants.create({ graphId: "agent" });
    const thread = await owner.threads.create();
    const input = { messages: [{ role: "human", content: "Checkpoint test" }] };
    await owner.runs.wait(thread.thread_id, "agent", { input, config });

    // Get history to find a checkpoint
    const history = await owner.threads.getHistory(thread.thread_id);
    if (history.length === 0) {
      return; // Skip if no checkpoints
    }

    const checkpointId = history[history.length - 1].checkpoint?.checkpoint_id;
    if (!checkpointId) {
      return; // Skip if no checkpoint ID
    }

    await expect(
      otherUser.threads.getState(thread.thread_id, checkpointId)
    ).rejects.toThrow("HTTP 404");
  }
);

it.skipIf(process.version.startsWith("v18."))(
  "assistant version leakage",
  async () => {
    const owner = await createJwtClient("johndoe", ["assistants:write"]);
    const otherUser = await createJwtClient("alice", ["assistants:write"]);

    const assistant = await owner.assistants.create({ graphId: "agent" });
    const someId = crypto.randomUUID();
    const result = await owner.assistants.update(assistant.assistant_id, {
      metadata: { foo: someId },
    });
    expect(result.metadata?.foo).toBe(someId);

    await expect(
      otherUser.assistants.getVersions(assistant.assistant_id)
    ).rejects.toThrow("HTTP 404");
    await expect(
      otherUser.assistants.setLatest(assistant.assistant_id, 1)
    ).rejects.toThrow("HTTP 404");
  }
);

it.skipIf(process.version.startsWith("v18."))(
  "assistant set latest",
  async () => {
    const owner = await createJwtClient("johndoe", ["assistants:write"]);
    const otherUser = await createJwtClient("alice", ["assistants:write"]);

    const assistant = await owner.assistants.create({ graphId: "agent" });
    const updated = await owner.assistants.update(assistant.assistant_id, {
      metadata: { foo: "bar" },
    });
    expect(updated.metadata?.foo).toBe("bar");

    await expect(
      otherUser.assistants.setLatest(assistant.assistant_id, 1)
    ).rejects.toThrow("HTTP 404");

    const result = await owner.assistants.setLatest(assistant.assistant_id, 1);
    expect(result.assistant_id).toBe(assistant.assistant_id);
    expect(result.version).toBe(1);
  }
);

it.skipIf(process.version.startsWith("v18."))(
  "assistant search filtering",
  async () => {
    const user1 = await createJwtClient("johndoe", ["assistants:write"]);
    const user2 = await createJwtClient("alice", ["assistants:write"]);

    const assistant1 = await user1.assistants.create({ graphId: "agent" });
    const assistant2 = await user2.assistants.create({ graphId: "agent" });

    // each user should only see their own assistants
    const results1 = await user1.assistants.search();
    expect(results1).toContainEqual(
      expect.objectContaining({ assistant_id: assistant1.assistant_id })
    );
    expect(results1).not.toContainEqual(
      expect.objectContaining({ assistant_id: assistant2.assistant_id })
    );

    const results2 = await user2.assistants.search();
    expect(results2).toContainEqual(
      expect.objectContaining({ assistant_id: assistant2.assistant_id })
    );
    expect(results2).not.toContainEqual(
      expect.objectContaining({ assistant_id: assistant1.assistant_id })
    );
  }
);

it.skipIf(process.version.startsWith("v18."))(
  "thread copy authorization (by owner)",
  async () => {
    const owner = await createJwtClient("johndoe", ["me"]);
    const otherUser = await createJwtClient("alice", ["me"]);

    const thread = await owner.threads.create();

    // Other user can't copy the thread
    await expect(otherUser.threads.copy(thread.thread_id)).rejects.toThrow(
      "HTTP 409"
    );

    // Owner can copy the thread
    const copiedThread = await owner.threads.copy(thread.thread_id);
    expect(copiedThread).not.toBeNull();
  }
);

it.skipIf(process.version.startsWith("v18."))(
  "thread copy authorization (requires read and write)",
  async () => {
    const writer = await createJwtClient("johndoe", ["me"]);
    const reader = await createJwtClient("johndoe", ["threads:read"]);

    const thread = await writer.threads.create();

    // Can read the thread from both...
    const readerThread = await reader.threads.get(thread.thread_id);
    const writerThread = await writer.threads.get(thread.thread_id);
    expect(thread).toEqual(readerThread);
    expect(thread).toEqual(writerThread);

    // But can only copy the thread from the writer
    const copiedThread = await writer.threads.copy(thread.thread_id);
    expect(copiedThread).not.toBeNull();
    expect(copiedThread.thread_id).not.toBe(thread.thread_id);

    await expect(reader.threads.copy(thread.thread_id)).rejects.toThrow(
      "HTTP 403: Not authorized"
    );
  }
);

it.skipIf(process.version.startsWith("v18."))(
  "thread history authorization",
  async () => {
    const owner = await createJwtClient("johndoe", ["me"]);
    const otherUser = await createJwtClient("alice", ["me"]);

    const thread = await owner.threads.create();
    const input = { messages: [{ role: "human", content: "foo" }] };

    await owner.runs.wait(thread.thread_id, "agent", { input, config });
    const history = await owner.threads.getHistory(thread.thread_id);
    expect(history).toHaveLength(5);

    await expect(
      otherUser.threads.getHistory(thread.thread_id)
    ).rejects.toThrow("HTTP 404");
  }
);

it.skipIf(process.version.startsWith("v18."))(
  "test stateless runs",
  async () => {
    const owner = await createJwtClient("johndoe", ["me", "assistants:write"]);
    const assistant = await owner.assistants.create({ graphId: "agent" });
    const input = {
      messages: [{ role: "human", content: "stateless run test" }],
    };

    const values = await owner.runs.wait(null, assistant.assistant_id, {
      input,
      config,
    });

    expect(values).not.toBeNull();
    const chunks = await gatherIterator(
      owner.runs.stream(null, assistant.assistant_id, { input, config })
    );

    expect(chunks.find((i) => i.event === "error")).not.toBeDefined();
  }
);

it("info endpoint", async () => {
  const res = await fetch(API_URL + "/info");
  expect(res.status).toBe(200);

  const json = await res.json();
  expect(json).toMatchObject({ version: expect.any(String) });
});

describe("auth filter matching", () => {
  it.each([
    // undefined/empty cases
    [
      "should return true when filters is undefined",
      { a: "value" },
      undefined,
      true,
    ],
    ["should handle empty metadata", {}, { a: "foo" }, false],
    ["should handle empty filters", { a: "foo", b: "bar" }, {}, true],
    // Exact string matching
    [
      "should match exact string values",
      { a: "foo", b: "bar" },
      { a: "foo" },
      true,
    ],
    [
      "should not match different string values",
      { a: "foo", b: "bar" },
      { a: "baz" },
      false,
    ],
    // $eq operator
    [
      "should match using $eq operator",
      { a: "foo", b: "bar" },
      { a: { $eq: "foo" } },
      true,
    ],
    [
      "should not match using $eq operator with different values",
      { a: "foo", b: "bar" },
      { a: { $eq: "baz" } },
      false,
    ],
    // $contains operator with string
    [
      "should match using $contains operator with string",
      { a: ["foo", "bar", "baz"] },
      { a: { $contains: "bar" } },
      true,
    ],
    [
      "should not match using $contains operator when value not in array",
      { a: ["foo", "bar", "baz"] },
      { a: { $contains: "qux" } },
      false,
    ],
    [
      "should return false when using $contains on non-array metadata",
      { a: "bar" },
      { a: { $contains: "bar" } },
      false,
    ],
    // $contains operator with array
    [
      "should match using $contains operator with array (all values must be present)",
      { a: ["foo", "bar", "baz", "qux"] },
      { a: { $contains: ["bar", "baz"] } },
      true,
    ],
    [
      "should not match using $contains operator with array when not all values present",
      { a: ["foo", "bar"] },
      { a: { $contains: ["bar", "baz"] } },
      false,
    ],
    // Multiple conditions
    [
      "should match multiple filter conditions",
      {
        a: "foo",
        b: "bar",
        c: ["baz", "qux"],
      },
      {
        a: "foo",
        c: { $contains: "baz" },
      },
      true,
    ],
    [
      "should not match when any filter condition fails",
      {
        a: "foo",
        b: "bar",
        c: ["baz", "qux"],
      },
      {
        a: "different",
        c: { $contains: "baz" },
      },
      false,
    ],
    ["should handle missing metadata keys", { a: "foo" }, { b: "bar" }, false],
  ])(
    "$1",
    (
      name: string,
      metadata: Record<string, unknown> | undefined,
      filters: AuthFilters,
      expected: boolean
    ) => {
      expect(isAuthMatching(metadata, filters)).toBe(expected);
    }
  );
});
