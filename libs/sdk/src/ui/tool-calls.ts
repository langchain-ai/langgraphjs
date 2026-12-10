import type { BaseMessage } from "@langchain/core/messages";
import { ToolMessage } from "@langchain/core/messages";
import type { AssembledToolCall } from "./tool-payload.js";
import { parseToolOutput } from "./tool-payload.js";

const parsedToolMessageOutputCache = new WeakMap<
  BaseMessage,
  { content: unknown; output: unknown | null }
>();

function parseToolMessageOutput(message: ToolMessage): unknown | null {
  const { content } = message;
  const cached = parsedToolMessageOutputCache.get(message);
  if (cached !== undefined && Object.is(cached.content, content)) {
    return cached.output;
  }
  const output = parseToolOutput(content);
  parsedToolMessageOutputCache.set(message, { content, output });
  return output;
}

function applyToolMessageToCall(
  current: AssembledToolCall,
  message: ToolMessage
): AssembledToolCall | undefined {
  if (message.status === "error") {
    if (current.status === "error") return undefined;
    return {
      ...current,
      output: null,
      status: "error",
      error: message.text,
    };
  }
  if (current.status === "finished" && current.output != null) return undefined;

  const output = parseToolMessageOutput(message);
  if (output == null) return undefined;

  return {
    ...current,
    output,
    status: "finished",
    error: undefined,
  };
}

/**
 * Insert or replace an assembled tool call by call id.
 *
 * ToolCallAssembler mutates its active handle in place as `tool-finished` /
 * `tool-error` events arrive. Publish a fresh object here so framework
 * adapters that pass individual tool calls as props (notably Vue's shallow
 * prop tracking) observe status/output changes.
 */
export function upsertToolCall(
  current: readonly AssembledToolCall[],
  next: AssembledToolCall
): AssembledToolCall[] {
  const snapshot = { ...next };
  const idx = current.findIndex((toolCall) => toolCall.callId === next.callId);
  if (idx < 0) return [...current, snapshot];
  const updated = current.slice();
  updated[idx] = snapshot;
  return updated;
}

/**
 * Backfill unfinished tool-call handles from authoritative ToolMessages in a
 * values snapshot. This covers headless tools whose graph state contains the
 * result even when the `tools` channel omits a matching `tool-finished` event.
 * A ToolMessage with `status: "error"` fails its call, with the message's
 * text as `error`.
 */
export function reconcileToolCallsFromMessages(
  toolCalls: readonly AssembledToolCall[],
  messages: readonly BaseMessage[]
): AssembledToolCall[] {
  if (toolCalls.length === 0 || messages.length === 0) {
    return toolCalls as AssembledToolCall[];
  }

  let indexByCallId: Map<string, number> | undefined;
  let updated: AssembledToolCall[] | undefined;

  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i];
    if (!ToolMessage.isInstance(message)) continue;
    const callId = message.tool_call_id;
    if (typeof callId !== "string" || callId.length === 0) continue;

    if (indexByCallId === undefined) {
      indexByCallId = new Map();
      for (let j = 0; j < toolCalls.length; j += 1) {
        const id = toolCalls[j].callId;
        if (!indexByCallId.has(id)) {
          indexByCallId.set(id, j);
        }
      }
    }

    const idx = indexByCallId.get(callId);
    if (idx === undefined) continue;

    const next = applyToolMessageToCall((updated ?? toolCalls)[idx], message);
    if (next === undefined) continue;

    updated ??= toolCalls.slice();
    updated[idx] = next;
  }
  return updated ?? (toolCalls as AssembledToolCall[]);
}

/**
 * Build scoped tool-call handles from an authoritative `values.messages`
 * snapshot. Used when an idle thread hydrates card panels from checkpoint
 * history instead of replaying scoped `/events`.
 *
 * A call with no ToolMessage is `"running"`, or `"incomplete"` when no run
 * can still answer it: `options.isLoading` is `false`, a later message
 * closed its turn, or its message comes no later than the message with id
 * `options.newTurnAfter`. `isLoading` defaults to `true`.
 */
export function seedToolCallsFromMessages(
  namespace: readonly string[],
  messages: readonly BaseMessage[],
  options?: { isLoading?: boolean; newTurnAfter?: string }
): AssembledToolCall[] {
  if (messages.length === 0) return [];

  const isLoading = options?.isLoading ?? true;
  let lastTurn = messages.length - 1;
  while (lastTurn >= 0 && ToolMessage.isInstance(messages[lastTurn])) {
    lastTurn -= 1;
  }
  if (options?.newTurnAfter != null) {
    const before = messages.findIndex(
      (message) => message.id === options.newTurnAfter
    );
    if (before >= 0) lastTurn = Math.max(lastTurn, before + 1);
  }

  const toolCalls: AssembledToolCall[] = [];
  const indexByCallId = new Map<string, number>();
  const toolMessages: ToolMessage[] = [];

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (ToolMessage.isInstance(message)) {
      const callId = message.tool_call_id;
      if (typeof callId === "string" && callId.length > 0) {
        toolMessages.push(message);
      }
    }
    const raw = (message as unknown as { tool_calls?: unknown }).tool_calls;
    if (!Array.isArray(raw)) continue;
    for (let j = 0; j < raw.length; j += 1) {
      const toolCall = raw[j];
      if (toolCall == null || typeof toolCall !== "object") continue;
      const record = toolCall as {
        id?: unknown;
        name?: unknown;
        args?: unknown;
      };
      if (typeof record.id !== "string" || record.id.length === 0) continue;
      if (typeof record.name !== "string" || record.name.length === 0) {
        continue;
      }
      // Mirrors `shouldIgnoreScopedTaskToolEvent`: the wrapper `task` call
      // is represented by the subagent card itself, not as an inner tool.
      if (namespace.length > 0 && record.name === "task") continue;
      const args = record.args ?? {};
      const next: AssembledToolCall = {
        id: record.id,
        callId: record.id,
        name: record.name,
        namespace: [...namespace, `tools:${record.id}`],
        input: args,
        args,
        output: null,
        status: isLoading && index >= lastTurn ? "running" : "incomplete",
        error: undefined,
      };
      const existingIdx = indexByCallId.get(record.id);
      if (existingIdx === undefined) {
        indexByCallId.set(record.id, toolCalls.length);
        toolCalls.push(next);
      } else {
        toolCalls[existingIdx] = next;
      }
    }
  }

  for (let i = 0; i < toolMessages.length; i += 1) {
    const message = toolMessages[i];
    const idx = indexByCallId.get(message.tool_call_id);
    if (idx === undefined) continue;
    const next = applyToolMessageToCall(toolCalls[idx], message);
    if (next !== undefined) {
      toolCalls[idx] = next;
    }
  }

  return toolCalls;
}
