import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.restoreAllMocks();
});

it("threads.stream skips the warning for a call RemoteGraph marks, then warns the next one", async () => {
  vi.resetModules();
  const { Client } = await import("../index.js");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

  const config = { apiUrl: "http://localhost:9999", apiKey: null };
  const marked = {
    assistantId: "my-agent",
    [Symbol.for("langgraph.threads_stream.skip_deprecation_warning")]: true,
  };
  new Client(config).threads.stream(marked);
  expect(warn).not.toHaveBeenCalled();

  new Client(config).threads.stream({ assistantId: "my-agent" });
  expect(warn).toHaveBeenCalledOnce();
});

it("threads.stream prints its deprecation warning once across calls", async () => {
  vi.resetModules();
  const { Client } = await import("../index.js");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

  const config = { apiUrl: "http://localhost:9999", apiKey: null };
  new Client(config).threads.stream({ assistantId: "my-agent" });
  new Client(config).threads.stream("my-thread", { assistantId: "my-agent" });

  expect(warn).toHaveBeenCalledOnce();
  expect(warn).toHaveBeenCalledWith(
    "@langchain/langgraph-sdk: client.threads.stream() is deprecated and will be removed in the next major. Use client.runs.stream() to start a run and stream it, client.runs.joinStream() to join a run's stream, or client.threads.joinStream() to follow a thread. See https://docs.langchain.com/oss/javascript/migrate/event-streaming"
  );
});
