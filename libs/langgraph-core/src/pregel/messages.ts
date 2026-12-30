import {
  BaseCallbackHandler,
  HandleLLMNewTokenCallbackFields,
  NewTokenIndices,
} from "@langchain/core/callbacks/base";
import {
  AIMessageChunk,
  BaseMessage,
  isBaseMessage,
  isBaseMessageChunk,
  isToolMessage,
} from "@langchain/core/messages";
import { Serialized } from "@langchain/core/load/serializable";
import {
  ChatGeneration,
  ChatGenerationChunk,
  LLMResult,
} from "@langchain/core/outputs";
import { ChainValues } from "@langchain/core/utils/types";

import { isCommand, TAG_HIDDEN, TAG_NOSTREAM } from "../constants.js";
import {
  isOutsideStream,
  StreamChunk,
  eventNamespace,
  type StreamNamespaceOptions,
} from "./stream.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Meta = [string[], Record<string, any>];

function isChatGenerationChunk(x: unknown): x is ChatGenerationChunk {
  return isBaseMessage((x as ChatGenerationChunk)?.message);
}

function normalizeStreamMetadata(
  options: StreamNamespaceOptions | undefined,
  metadata?: Record<string, unknown>,
  tags?: string[],
  name?: string
): Meta | undefined {
  if (!metadata) {
    return undefined;
  }
  const streamNamespace = metadata.langgraph_checkpoint_ns as
    | string
    | undefined;
  const checkpointNs = metadata.checkpoint_ns as string | undefined;
  const namespace = streamNamespace ?? checkpointNs;
  if (!namespace) {
    return undefined;
  }
  return [
    eventNamespace(namespace, metadata, options),
    { tags, name, ...metadata },
  ];
}

/**
 * A callback handler that implements stream_mode=messages.
 * Collects messages from (1) chat model stream events and (2) node outputs.
 */
// TODO: Make this import and explicitly implement the
// CallbackHandlerPrefersStreaming interface once we drop support for core 0.2
export class StreamMessagesHandler extends BaseCallbackHandler {
  name = "StreamMessagesHandler";

  streamFn: (streamChunk: StreamChunk) => void;

  metadatas: Record<string, Meta | undefined> = {};

  seen: Record<string, BaseMessage> = {};

  emittedChatModelRunIds: Record<string, boolean> = {};

  stableMessageIdMap: Record<string, string> = {};

  lc_prefer_streaming = true;

  // Inline, so no token lands after the stream closed, where push() drops it.
  awaitHandlers = true;

  namespaceOptions?: StreamNamespaceOptions;

  private disposed = false;

  constructor(
    streamFn: (streamChunk: StreamChunk) => void,
    namespaceOptions?: StreamNamespaceOptions
  ) {
    super();
    this.streamFn = streamFn;
    this.namespaceOptions = namespaceOptions;
  }

  dispose() {
    this.disposed = true;
    this.streamFn = () => {};
    this.metadatas = {};
    this.seen = {};
    this.emittedChatModelRunIds = {};
    this.stableMessageIdMap = {};
  }

  _emit(
    meta: Meta,
    message: BaseMessage,
    runId: string | undefined,
    dedupe = false,
    outputIdx?: number
  ) {
    if (this.disposed) return;
    if (
      dedupe &&
      message.id !== undefined &&
      this.seen[message.id] !== undefined
    ) {
      return;
    }

    let messageId = message.id;

    if (runId != null) {
      if (isToolMessage(message)) {
        // Distinguish tool messages by tool call ID.
        messageId ??= `run-${runId}-tool-${message.tool_call_id}`;
      } else if (outputIdx !== undefined) {
        // A node's outputs are separate messages, not chunks of one, and the
        // messages reducer keeps one message per id.
        messageId ??= `run-${runId}-out-${outputIdx}`;
      } else {
        // For instance in ChatAnthropic, the first chunk has an message ID
        // but the subsequent chunks do not. To avoid clients seeing two messages
        // we rename the message ID if it's being auto-set to `run-${runId}`
        // (see https://github.com/langchain-ai/langchainjs/pull/6646).
        if (messageId == null || messageId === `run-${runId}`) {
          messageId =
            this.stableMessageIdMap[runId] ?? messageId ?? `run-${runId}`;
        }

        this.stableMessageIdMap[runId] ??= messageId;
      }
    }

    if (messageId !== message.id) {
      // eslint-disable-next-line no-param-reassign
      message.id = messageId;

      // eslint-disable-next-line no-param-reassign
      message.lc_kwargs.id = messageId;
    }

    if (message.id != null) this.seen[message.id] = message;
    this.streamFn([meta[0], "messages", [message, meta[1]]]);
  }

  handleChatModelStart(
    _llm: Serialized,
    _messages: BaseMessage[][],
    runId: string,
    _parentRunId?: string,
    _extraParams?: Record<string, unknown>,
    tags?: string[],
    metadata?: Record<string, unknown>,
    name?: string
  ) {
    if (this.disposed) return;
    if (
      metadata &&
      // Include legacy LangGraph SDK tag
      (!tags || (!tags.includes(TAG_NOSTREAM) && !tags.includes("nostream")))
    ) {
      const meta = normalizeStreamMetadata(
        this.namespaceOptions,
        metadata,
        tags,
        name
      );
      if (meta && isOutsideStream(meta[0], this.namespaceOptions)) return;
      this.metadatas[runId] = meta;
    }
  }

  handleLLMNewToken(
    token: string,
    _idx: NewTokenIndices,
    runId: string,
    _parentRunId?: string,
    _tags?: string[],
    fields?: HandleLLMNewTokenCallbackFields
  ) {
    const chunk = fields?.chunk;
    this.emittedChatModelRunIds[runId] = true;
    if (this.metadatas[runId] !== undefined) {
      if (isChatGenerationChunk(chunk)) {
        this._emit(this.metadatas[runId], chunk.message, runId);
      } else {
        this._emit(
          this.metadatas[runId],
          new AIMessageChunk({ content: token }),
          runId
        );
      }
    }
  }

  handleLLMEnd(output: LLMResult, runId: string) {
    // Filter out runs that we do not have metadata for
    if (this.metadatas[runId] === undefined) return;

    // In JS, non-streaming runs do not call handleLLMNewToken at the model level
    if (!this.emittedChatModelRunIds[runId]) {
      const chatGeneration = output.generations?.[0]?.[0] as ChatGeneration;
      if (isBaseMessage(chatGeneration?.message)) {
        this._emit(this.metadatas[runId], chatGeneration?.message, runId, true);
      }
      delete this.emittedChatModelRunIds[runId];
    }
    delete this.metadatas[runId];
    delete this.stableMessageIdMap[runId];
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handleLLMError(_err: any, runId: string) {
    delete this.metadatas[runId];
  }

  handleChainStart(
    _chain: Serialized,
    inputs: ChainValues,
    runId: string,
    _parentRunId?: string,
    tags?: string[],
    metadata?: Record<string, unknown>,
    _runType?: string,
    name?: string
  ) {
    if (this.disposed) return;
    if (
      metadata !== undefined &&
      name === metadata.langgraph_node &&
      (tags === undefined || !tags.includes(TAG_HIDDEN))
    ) {
      const meta = normalizeStreamMetadata(
        this.namespaceOptions,
        metadata,
        tags,
        name
      );
      if (meta && isOutsideStream(meta[0], this.namespaceOptions)) return;
      this.metadatas[runId] = meta;

      if (typeof inputs === "object") {
        for (const value of Object.values(inputs)) {
          if (
            (isBaseMessage(value) || isBaseMessageChunk(value)) &&
            value.id !== undefined
          ) {
            this.seen[value.id] = value;
          } else if (Array.isArray(value)) {
            for (const item of value) {
              if (
                (isBaseMessage(item) || isBaseMessageChunk(item)) &&
                item.id !== undefined
              ) {
                this.seen[item.id] = item;
              }
            }
          }
        }
      }
    }
  }

  handleChainEnd(outputs: ChainValues, runId: string) {
    const metadata = this.metadatas[runId];
    delete this.metadatas[runId];
    if (metadata === undefined) return;

    let outputIdx = 0;
    const emit = (value: unknown) => {
      if (isBaseMessage(value)) {
        this._emit(metadata, value, runId, true, outputIdx);
        outputIdx += 1;
      }
    };
    const emitOutput = (output: unknown): void => {
      if (isCommand(output)) {
        emitOutput(output.update);
      } else if (isBaseMessage(output)) {
        emit(output);
      } else if (Array.isArray(output)) {
        // As in Python, a list holding a Command is a node's list of updates,
        // each searched like a whole output; any other list holds messages.
        const updates = output.some(isCommand);
        for (const value of output) {
          if (updates) emitOutput(value);
          else emit(value);
        }
      } else if (output != null && typeof output === "object") {
        for (const value of Object.values(output)) {
          if (Array.isArray(value)) emitOutput(value);
          else emit(value);
        }
      }
    };
    emitOutput(outputs);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handleChainError(_err: any, runId: string) {
    delete this.metadatas[runId];
  }
}
