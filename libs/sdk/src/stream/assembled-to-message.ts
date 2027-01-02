/**
 * Convert the protocol-native {@link AssembledMessage} (a namespace +
 * content-block bag) into a class instance from
 * `@langchain/core/messages`.
 *
 * The v2 messages channel carries `role` on the `message-start`
 * event, but `MessageAssembler` drops it by the time it produces an
 * `AssembledMessage`. The selector-side caller therefore captures the
 * role separately (via the assembler's per-update hook, see
 * `projections/messages.ts`) and passes it in.
 *
 * The conversion is intentionally lossless in the limit: when the
 * message finishes we emit the same BaseMessage shape that a
 * `values.messages` entry would round-trip to via
 * {@link tryCoerceMessageLikeToMessage}. Mid-stream, partial blocks
 * (e.g. tool_call_chunk) are folded into the same shape so the UI
 * can render an incrementally-completing message.
 */
import {
  AIMessage,
  AIMessageChunk,
  HumanMessage,
  SystemMessage,
  ToolMessage,
  type BaseMessage,
  type UsageMetadata,
} from "@langchain/core/messages";
import type { ContentBlock, MessageRole, UsageInfo } from "@langchain/protocol";
import type { AssembledMessage } from "../client/stream/messages.js";

export type ExtendedMessageRole = MessageRole | "tool";

export interface AssembledToMessageInput {
  /** Stable message id (from `MessageStartData.id`). */
  id?: string;
  /** Author role captured from the `message-start` event. */
  role: ExtendedMessageRole;
  /** Content blocks assembled so far. */
  blocks: ContentBlock[];
  /** Namespace associated with the streamed message. */
  namespace?: readonly string[];
  /** Graph node associated with the streamed message. */
  node?: string;
  runId?: string;
  /** Tool-call id a `role: "tool"` message is responding to, if any. */
  toolCallId?: string;
  /** Provider metadata (populated on `message-start`). */
  metadata?: Readonly<Record<string, unknown>>;
  /** Final-token usage (populated on `message-finish`). */
  usage?: UsageInfo;
  /** Response metadata (populated on `message-finish`). */
  finishMetadata?: Readonly<Record<string, unknown>>;
  /** Finish reason (populated on `message-finish`). */
  finishReason?: string;
}

/**
 * Produce a `BaseMessage` class instance from an in-progress or
 * finished assembled message. Safe to call repeatedly across deltas —
 * each call returns a new instance whose content reflects the
 * currently-observed blocks.
 */
export function assembledToBaseMessage(
  input: AssembledToMessageInput
): BaseMessage {
  const {
    id,
    role,
    blocks,
    namespace,
    node,
    runId,
    toolCallId,
    metadata,
    usage,
    finishMetadata,
    finishReason,
  } = input;
  const textContent = extractContentString(blocks);
  const toolCalls = extractToolCalls(blocks);
  const toolCallChunks = extractToolCallChunks(blocks);
  const additionalKwargs = {
    ...(namespace != null ? { namespace } : {}),
    ...(node != null ? { node } : {}),
    ...(runId != null ? { run_id: runId } : {}),
    ...(metadata != null ? { metadata } : {}),
    ...(usage != null ? { usage } : {}),
  };
  const hasAdditionalKwargs = Object.keys(additionalKwargs).length > 0;
  const responseMetadata = {
    ...(finishReason != null ? { finish_reason: finishReason } : {}),
    ...finishMetadata,
  };

  switch (role) {
    case "human":
      return new HumanMessage({
        ...(id != null ? { id } : {}),
        content: textContent,
        ...(hasAdditionalKwargs ? { additional_kwargs: additionalKwargs } : {}),
        ...(Object.keys(responseMetadata).length > 0
          ? { response_metadata: responseMetadata }
          : {}),
      });
    case "system":
      return new SystemMessage({
        ...(id != null ? { id } : {}),
        content: textContent,
        ...(hasAdditionalKwargs ? { additional_kwargs: additionalKwargs } : {}),
        ...(Object.keys(responseMetadata).length > 0
          ? { response_metadata: responseMetadata }
          : {}),
      });
    case "tool":
      return new ToolMessage({
        ...(id != null ? { id } : {}),
        content: textContent,
        tool_call_id: toolCallId ?? "",
        ...(hasAdditionalKwargs ? { additional_kwargs: additionalKwargs } : {}),
        ...(Object.keys(responseMetadata).length > 0
          ? { response_metadata: responseMetadata }
          : {}),
      });
    case "ai":
    default: {
      // Use `AIMessageChunk` whenever tool_call_chunks are present —
      // the concrete `AIMessage` class silently DROPS the
      // `tool_call_chunks` field, which would leave mid-stream tool
      // calls invisible to the UI (it sees an AI message with empty
      // content and no tool calls, rendering a blank bubble until
      // `content-block-finish` finally promotes the chunks to
      // finalized `tool_calls`). The chunk class is assignment-compatible
      // with `BaseMessage` and round-trips through the merge logic.
      const payload = {
        ...(id != null ? { id } : {}),
        content: cloneContentBlocks(blocks),
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        ...(toolCallChunks.length > 0
          ? { tool_call_chunks: toolCallChunks }
          : {}),
        ...(hasAdditionalKwargs ? { additional_kwargs: additionalKwargs } : {}),
        usage_metadata: normalizeUsage(usage),
        response_metadata: {
          ...responseMetadata,
          output_version: "v1" as const,
        },
      };
      return toolCallChunks.length > 0
        ? new AIMessageChunk(
            payload as ConstructorParameters<typeof AIMessageChunk>[0]
          )
        : new AIMessage(payload as ConstructorParameters<typeof AIMessage>[0]);
    }
  }
}

/**
 * Convenience: given the raw assembled message + the role captured
 * from `message-start`, produce a `BaseMessage` with the same id.
 */
export function assembledMessageToBaseMessage(
  assembled: AssembledMessage,
  role: ExtendedMessageRole,
  extras: { toolCallId?: string } = {}
): BaseMessage {
  return assembledToBaseMessage({
    id: assembled.id,
    role,
    blocks: assembled.blocks,
    namespace: assembled.namespace,
    node: assembled.node,
    runId: assembled.runId,
    toolCallId: extras.toolCallId,
    metadata: assembled.metadata,
    usage: assembled.usage,
    finishMetadata: assembled.finishMetadata,
    finishReason: assembled.finishReason,
  });
}

// ---------- helpers ----------

function normalizeUsage(
  usage: UsageInfo | undefined
): UsageMetadata | undefined {
  if (usage == null) return undefined;
  return {
    ...usage,
    input_tokens: usage.input_tokens ?? 0,
    output_tokens: usage.output_tokens ?? 0,
    total_tokens: usage.total_tokens ?? 0,
  };
}

function extractContentString(blocks: ContentBlock[]): string {
  let out = "";
  for (const block of blocks) {
    if (
      block.type === "text" &&
      typeof (block as { text?: unknown }).text === "string"
    ) {
      out += (block as { text: string }).text;
    }
  }
  return out;
}

function cloneContentBlocks(blocks: ContentBlock[]): ContentBlock[] {
  return blocks.map((block) => structuredClone(block));
}

interface LooseToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  type: "tool_call";
}

function extractToolCalls(blocks: ContentBlock[]): LooseToolCall[] {
  const out: LooseToolCall[] = [];
  for (const block of blocks) {
    if (block.type !== "tool_call" && block.type !== "tool_use") continue;
    const tc = block as ToolCallLikeBlock;
    out.push({
      id: tc.id ?? "",
      name: tc.name ?? "",
      args: normalizeToolCallArgs(tc.args ?? tc.input),
      type: "tool_call",
    });
  }
  return out;
}

interface ToolCallLikeBlock {
  id?: string;
  name?: string;
  args?: unknown;
  input?: unknown;
}

interface LooseToolCallChunk {
  id?: string;
  name?: string;
  args?: string;
  index?: number;
  type: "tool_call_chunk";
}

function extractToolCallChunks(blocks: ContentBlock[]): LooseToolCallChunk[] {
  // Dedupe chunks by index (or id when index is missing) so we only
  // emit the last chunk per tool call. This matches the LangGraph
  // protocol expectation that the final chunk per index carries the
  // cumulative args snapshot. Some OpenAI-compatible proxies
  // re-emit the full cumulative args per chunk (instead of true
  // incremental deltas); without dedup, the downstream consumer
  // concatenates the args and produces "{}{}{}" instead of "{}".
  // See #2570.
  const byKey = new Map<string, LooseToolCallChunk>();
  const stripeOrder: string[] = [];
  for (const block of blocks) {
    if (block.type !== "tool_call_chunk") continue;
    const tc = block as {
      id?: string;
      name?: string;
      args?: string;
      index?: number;
    };
    const chunk: LooseToolCallChunk = {
      id: tc.id,
      name: tc.name,
      args: tc.args,
      index: tc.index,
      type: "tool_call_chunk",
    };
    // Use `index` as the primary key. Fall back to `id` when index is
    // missing. If neither is present, append a synthetic index so the
    // chunk is preserved but its key is unique to its position.
    const key =
      tc.index != null ? `i:${tc.index}` : tc.id != null ? `k:${tc.id}` : null;
    if (key === null) {
      // No key to dedupe on; preserve order but allow duplicates.
      stripeOrder.push(`__unkeyed:${stripeOrder.length}`);
      byKey.set(stripeOrder[stripeOrder.length - 1]!, chunk);
    } else if (!byKey.has(key)) {
      stripeOrder.push(key);
      byKey.set(key, chunk);
    } else {
      // Replace the existing chunk with the same key. The last one wins.
      byKey.set(key, chunk);
    }
  }
  return stripeOrder.map((k) => byKey.get(k)!);
}

function normalizeToolCallArgs(value: unknown): Record<string, unknown> {
  if (value != null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === "string" && value.length > 0) {
    try {
      const parsed = JSON.parse(value);
      if (
        parsed != null &&
        typeof parsed === "object" &&
        !Array.isArray(parsed)
      ) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Partial streaming input is represented via tool_call_chunks.
    }
  }
  return {};
}
