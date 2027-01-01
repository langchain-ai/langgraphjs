// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

import { useStream } from "./stream.js";
import type { Client } from "../client.js";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Counts how often message ids are read while `useStream` renders a thread
 * whose history holds `size` messages, including one unrelated rerender.
 */
async function countIdReads(size: number) {
  let reads = 0;
  const messages = Array.from({ length: size }, (_, i) => ({
    type: "human",
    content: `Message ${i}`,
    get id() {
      reads += 1;
      return `m${i}`;
    },
  }));
  const state = {
    values: { messages },
    next: [],
    tasks: [],
    metadata: {},
    checkpoint: { checkpoint_id: "c1" },
    parent_checkpoint: null,
  };
  const client = {
    threads: { getHistory: vi.fn().mockResolvedValue([state]) },
    runs: {},
  } as unknown as Client;

  let rerender: (value: number) => void = () => {};
  function Chat() {
    rerender = React.useState(0)[1];
    useStream({
      client,
      assistantId: "agent",
      threadId: "t1",
      fetchStateHistory: true,
    });
    return null;
  }

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(<Chat />));
  await act(async () => rerender(1));

  reads = 0;
  await act(async () => rerender(2));
  const rerenderReads = reads;
  await act(async () => root.unmount());
  container.remove();
  return rerenderReads;
}

describe("useStream message metadata cost", () => {
  it("does not rescan every message against every other message on rerender", async () => {
    const small = await countIdReads(100);
    const large = await countIdReads(800);

    // A linear pass reads ids a small constant number of times per message.
    // The quadratic scan reads ~size^2 ids (about 640k at 800 messages).
    expect(large).toBeLessThan(800 * 40);
    // Growing the thread 8x must not grow the work ~64x.
    expect(large).toBeLessThan(Math.max(small, 1) * 16);
  });
});
