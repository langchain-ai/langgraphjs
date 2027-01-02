import { type BaseMessage, ToolMessage } from "@langchain/core/messages";

export interface ReconcileMessagesFromValuesOptions {
  /**
   * Messages from the authoritative `values.messages` snapshot.
   */
  readonly valueMessages: readonly BaseMessage[];
  /**
   * Current message projection, including stream-assembled in-flight messages.
   */
  readonly currentMessages: readonly BaseMessage[];
  /**
   * Index from message id to current message position.
   */
  readonly currentIndexById: ReadonlyMap<string, number>;
  /**
   * Ids observed in the most recent previous `values.messages` snapshot.
   * If one of these ids is missing from the next snapshot, it is treated as
   * an explicit server-side removal.
   */
  readonly previousValueMessageIds: ReadonlySet<string>;
  /**
   * Optional stream-id filter. When supplied, only these current ids are
   * eligible to override the values snapshot. When omitted, any id present in
   * `currentIndexById` is eligible, preserving the root controller's historic
   * behavior.
   */
  readonly streamedMessageIds?: ReadonlySet<string>;
  /**
   * Allows callers to keep a values message even when a streamed message with
   * the same id exists. Used by the root controller when the values message
   * carries data the current copy lacks (finalized tool calls, or
   * same-content metadata such as committed `additional_kwargs`).
   */
  readonly preferValuesMessage?: (
    valuesMessage: BaseMessage,
    streamedMessage: BaseMessage
  ) => boolean;
  /**
   * When true, treat the snapshot as a non-authoritative (older / replayed)
   * view: never drop a current message just because it is absent from this
   * snapshot. Used on reconnect, where the content pump replays older
   * checkpoints after the authoritative `getState()` seed — an older
   * snapshot legitimately lacks later messages and must not remove them.
   */
  readonly addOnly?: boolean;
}

export interface ReconciledMessages {
  readonly messages: readonly BaseMessage[];
  readonly valueMessageIds: Set<string>;
}

/**
 * Merge an authoritative `values.messages` snapshot with the current streamed
 * message projection.
 *
 * Values remain authoritative for ordering and removals. Streamed messages
 * remain authoritative for in-flight content that has moved past this
 * snapshot. When the server echoes a same-id message with equal content
 * plus enrichment (tool calls, `additional_kwargs`, …), values win.
 * Stream-only messages are preserved until they either appear in values
 * or are known to have been removed.
 */
export function reconcileMessagesFromValues({
  valueMessages,
  currentMessages,
  currentIndexById,
  previousValueMessageIds,
  streamedMessageIds,
  preferValuesMessage,
  addOnly,
}: ReconcileMessagesFromValuesOptions): ReconciledMessages {
  const valueMessageIds = new Set<string>();
  const merged: BaseMessage[] = [];

  for (const valuesMessage of valueMessages) {
    const id = normalizedMessageId(valuesMessage);
    if (id == null) {
      merged.push(valuesMessage);
      continue;
    }

    valueMessageIds.add(id);
    const streamIdx = currentIndexById.get(id);
    const canUseStreamed =
      streamIdx != null &&
      (streamedMessageIds == null || streamedMessageIds.has(id));
    const streamedMessage = canUseStreamed
      ? currentMessages[streamIdx]
      : undefined;

    if (streamedMessage == null) {
      merged.push(valuesMessage);
    } else if (preferValuesMessage?.(valuesMessage, streamedMessage)) {
      merged.push(withMissingToolArtifact(valuesMessage, streamedMessage));
    } else {
      merged.push(
        addOnly
          ? streamedMessage
          : withMissingToolArtifact(streamedMessage, valuesMessage)
      );
    }
  }

  for (const existing of currentMessages) {
    const id = normalizedMessageId(existing);
    if (id == null) continue;
    if (valueMessageIds.has(id)) continue;
    // A previously-seen id missing from this snapshot is a server-side
    // removal — UNLESS this is an older/replayed snapshot (`addOnly`),
    // where the absence only means "this earlier checkpoint predates the
    // message", not "the message was removed".
    if (!addOnly && previousValueMessageIds.has(id)) continue;
    if (streamedMessageIds != null && !streamedMessageIds.has(id)) continue;
    merged.push(existing);
  }

  return {
    messages: messagesEqualList(currentMessages, merged)
      ? currentMessages
      : merged,
    valueMessageIds,
  };
}

// A committed tool artifact can arrive without stream-only metadata like
// the namespace or finish reason. Keep the chosen message and fill just
// the missing artifact from the other copy of the same result.
function withMissingToolArtifact(
  message: BaseMessage,
  other: BaseMessage
): BaseMessage {
  if (
    !ToolMessage.isInstance(message) ||
    message.artifact != null ||
    !ToolMessage.isInstance(other) ||
    other.artifact == null ||
    message.tool_call_id !== other.tool_call_id ||
    !jsonishEqual(message.content, other.content)
  ) {
    return message;
  }

  return new ToolMessage({
    ...(message.id != null ? { id: message.id } : {}),
    ...(message.name != null ? { name: message.name } : {}),
    content: message.content,
    tool_call_id: message.tool_call_id,
    ...(message.status != null ? { status: message.status } : {}),
    ...(message.metadata != null ? { metadata: message.metadata } : {}),
    additional_kwargs: message.additional_kwargs,
    response_metadata: message.response_metadata,
    artifact: other.artifact,
  });
}

/**
 * Build a position index for keyed messages.
 */
export function buildMessageIndex(
  messages: readonly BaseMessage[]
): Map<string, number> {
  const index = new Map<string, number>();
  messages.forEach((message, idx) => {
    const id = normalizedMessageId(message);
    if (id != null) index.set(id, idx);
  });
  return index;
}

/**
 * Decide whether a values message should replace a same-id streamed or
 * optimistic message.
 *
 * Values win when they carry data the current copy lacks:
 *   - finalized tool-call args (see
 *     {@link shouldPreferValuesMessageForToolCalls})
 *   - metadata enrichment or in-place nested metadata mutations with
 *     unchanged content (e.g. server-committed `additional_kwargs`, or
 *     `response_metadata.card.status` updating from `accepted` → `done`)
 *
 * Preferring is asymmetric: a lagging/poorer values snapshot must not
 * replace a richer current copy (seeded `getState()` metadata, messages-
 * channel `usage_metadata`, etc.) merely because the two messages differ.
 * Values that would drop nested metadata keys keep the current copy.
 *
 * In-place leaf mutations are only applied when
 * {@link ShouldPreferValuesMessageOptions.allowInPlaceMutations} is true
 * (the default). Callers pass `false` for stale/`addOnly` reconnect
 * snapshots so an older `accepted` card cannot overwrite a newer `done`.
 *
 * Streamed content still wins when it has moved past this snapshot, so
 * in-flight token streaming is not overwritten by a lagging values event.
 */
export interface ShouldPreferValuesMessageOptions {
  /**
   * When false, only prefer values for key-adding enrichment (or filling
   * empty metadata), not for same-key nested leaf mutations. Used for
   * lagging reconnect/`addOnly` snapshots.
   *
   * @default true
   */
  readonly allowInPlaceMutations?: boolean;
}

export function shouldPreferValuesMessage(
  valuesMessage: BaseMessage,
  streamedMessage: BaseMessage,
  options?: ShouldPreferValuesMessageOptions
): boolean {
  if (shouldPreferValuesMessageForToolCalls(valuesMessage, streamedMessage)) {
    return true;
  }
  if (!jsonishEqual(valuesMessage.content, streamedMessage.content)) {
    return false;
  }
  return valuesAddsMetadataEnrichment(valuesMessage, streamedMessage, options);
}

/** Metadata fields that a values echo may enrich on a same-id message. */
const METADATA_ENRICHMENT_KEYS = [
  "additional_kwargs",
  "response_metadata",
  "usage_metadata",
] as const;

/**
 * True when values adds or mutates metadata without stripping richer
 * fields already present on the current copy.
 *
 * Covers both key additions (optimistic human gaining
 * `additional_kwargs.attachments`) and — when
 * `allowInPlaceMutations` is true — in-place nested mutations of
 * existing keys (HITL card `status: accepted → done`) as long as every
 * nested key on the current field is retained.
 */
function valuesAddsMetadataEnrichment(
  valuesMessage: BaseMessage,
  streamedMessage: BaseMessage,
  options?: ShouldPreferValuesMessageOptions
): boolean {
  const allowInPlaceMutations = options?.allowInPlaceMutations !== false;
  const valuesRecord = valuesMessage as unknown as Record<string, unknown>;
  const streamedRecord = streamedMessage as unknown as Record<string, unknown>;

  let enriches = false;
  for (const key of METADATA_ENRICHMENT_KEYS) {
    const valuesField = valuesRecord[key];
    const streamedField = streamedRecord[key];
    if (jsonishEqual(valuesField, streamedField)) continue;

    const valuesEmpty = isEmptyMeta(valuesField);
    const streamedEmpty = isEmptyMeta(streamedField);

    if (valuesEmpty && !streamedEmpty) {
      // Preferring values would erase richer current metadata.
      return false;
    }
    if (!valuesEmpty && streamedEmpty) {
      enriches = true;
      continue;
    }
    // Both non-empty and differ.
    if (allowInPlaceMutations) {
      // Prefer values when it retains every nested key (leaf mutations
      // and added keys allowed). Dropping keys would erase richer
      // current metadata — keep the current copy.
      if (retainsAllNestedKeys(valuesField, streamedField)) {
        enriches = true;
        continue;
      }
      return false;
    }
    // Stale/addOnly snapshots: only treat as enrichment when values is
    // a shallow key-superset with equal existing values. Same-key leaf
    // mutations must not roll current metadata backward.
    if (isObjectShallowSuperset(valuesField, streamedField)) {
      enriches = true;
      continue;
    }
    return false;
  }
  return enriches;
}

function isEmptyMeta(value: unknown): boolean {
  if (value == null) return true;
  if (typeof value === "string") return value.length === 0;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") {
    return Object.keys(value as Record<string, unknown>).length === 0;
  }
  return false;
}

/**
 * True when `candidate` is a shallow object superset of `baseline`:
 * every baseline key is present with an equal value, and candidate has
 * at least one extra key.
 */
function isObjectShallowSuperset(
  candidate: unknown,
  baseline: unknown
): boolean {
  if (
    candidate == null ||
    baseline == null ||
    typeof candidate !== "object" ||
    typeof baseline !== "object" ||
    Array.isArray(candidate) ||
    Array.isArray(baseline)
  ) {
    return false;
  }
  const candidateRecord = candidate as Record<string, unknown>;
  const baselineRecord = baseline as Record<string, unknown>;
  const baselineKeys = Object.keys(baselineRecord);
  const candidateKeys = Object.keys(candidateRecord);
  if (candidateKeys.length <= baselineKeys.length) return false;
  for (const key of baselineKeys) {
    if (!Object.prototype.hasOwnProperty.call(candidateRecord, key)) {
      return false;
    }
    if (!jsonishEqual(candidateRecord[key], baselineRecord[key])) {
      return false;
    }
  }
  return true;
}

/**
 * True when `candidate` retains every nested key present on `baseline`.
 * Nested leaf values may differ (in-place mutations); missing keys mean
 * preferring candidate would erase richer current metadata.
 */
function retainsAllNestedKeys(candidate: unknown, baseline: unknown): boolean {
  if (baseline == null || typeof baseline !== "object") {
    // Leaf baseline — candidate may replace the value in place.
    return true;
  }
  if (
    candidate == null ||
    typeof candidate !== "object" ||
    Array.isArray(baseline) !== Array.isArray(candidate)
  ) {
    return false;
  }

  if (Array.isArray(baseline)) {
    const candidateArr = candidate as unknown[];
    const baselineArr = baseline as unknown[];
    if (candidateArr.length < baselineArr.length) return false;
    for (let i = 0; i < baselineArr.length; i += 1) {
      if (!retainsAllNestedKeys(candidateArr[i], baselineArr[i])) {
        return false;
      }
    }
    return true;
  }

  const candidateRecord = candidate as Record<string, unknown>;
  const baselineRecord = baseline as Record<string, unknown>;
  for (const key of Object.keys(baselineRecord)) {
    if (!Object.prototype.hasOwnProperty.call(candidateRecord, key)) {
      return false;
    }
    if (!retainsAllNestedKeys(candidateRecord[key], baselineRecord[key])) {
      return false;
    }
  }
  return true;
}

/**
 * Decide whether a values message carries tool-call data missing from the
 * streamed message.
 */
export function shouldPreferValuesMessageForToolCalls(
  valuesMessage: BaseMessage,
  streamedMessage: BaseMessage
): boolean {
  const valuesToolCalls = getMessageToolCalls(valuesMessage);
  if (valuesToolCalls.length === 0) return false;

  const streamedToolCalls = getMessageToolCalls(streamedMessage);
  if (streamedToolCalls.length < valuesToolCalls.length) return true;

  const streamedIds = new Set(
    streamedToolCalls
      .map((toolCall) => toolCall.id)
      .filter((id): id is string => typeof id === "string" && id.length > 0)
  );
  if (
    valuesToolCalls.some((toolCall) => {
      return typeof toolCall.id === "string" && !streamedIds.has(toolCall.id);
    })
  ) {
    return true;
  }

  // Values snapshots carry the finalized tool-call args. Prefer them only when
  // they add meaningful data, so empty placeholder args do not replace an
  // otherwise useful streamed message.
  return valuesToolCalls.some((valuesToolCall) => {
    const streamedToolCall = streamedToolCalls.find(
      (candidate) =>
        typeof valuesToolCall.id === "string" &&
        candidate.id === valuesToolCall.id
    );
    return (
      streamedToolCall != null &&
      hasMeaningfulArgs(valuesToolCall.args) &&
      !jsonishEqual(valuesToolCall.args, streamedToolCall.args)
    );
  });
}

function hasMeaningfulArgs(args: unknown): boolean {
  if (args == null) return false;
  if (typeof args === "string") return args.length > 0;
  if (typeof args === "object") return Object.keys(args).length > 0;
  return true;
}

export function messagesEqualList(
  previous: readonly BaseMessage[],
  next: readonly BaseMessage[]
): boolean {
  if (previous === next) return true;
  if (previous.length !== next.length) return false;
  for (let i = 0; i < previous.length; i += 1) {
    if (!messagesEqual(previous[i], next[i])) return false;
  }
  return true;
}

export function messagesEqual(
  previous: BaseMessage | undefined,
  next: BaseMessage | undefined
): boolean {
  if (previous === next) return true;
  if (previous == null || next == null) return false;
  const previousRecord = previous as unknown as Record<string, unknown>;
  const nextRecord = next as unknown as Record<string, unknown>;
  const previousType =
    typeof previous.getType === "function"
      ? previous.getType()
      : previousRecord.type;
  const nextType =
    typeof next.getType === "function" ? next.getType() : nextRecord.type;

  return (
    previous.id === next.id &&
    previousType === nextType &&
    jsonishEqual(previous.content, next.content) &&
    previousRecord.tool_call_id === nextRecord.tool_call_id &&
    previousRecord.status === nextRecord.status &&
    jsonishEqual(previousRecord.artifact, nextRecord.artifact) &&
    jsonishEqual(
      previousRecord.additional_kwargs,
      nextRecord.additional_kwargs
    ) &&
    jsonishEqual(
      previousRecord.response_metadata,
      nextRecord.response_metadata
    ) &&
    jsonishEqual(previousRecord.tool_calls, nextRecord.tool_calls) &&
    jsonishEqual(
      previousRecord.tool_call_chunks,
      nextRecord.tool_call_chunks
    ) &&
    jsonishEqual(previousRecord.usage_metadata, nextRecord.usage_metadata)
  );
}

function normalizedMessageId(message: BaseMessage): string | undefined {
  return typeof message.id === "string" && message.id.length > 0
    ? message.id
    : undefined;
}

function getMessageToolCalls(
  message: BaseMessage
): Array<{ id?: string; name?: string; args?: unknown }> {
  const raw = (message as unknown as { tool_calls?: unknown }).tool_calls;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (toolCall): toolCall is { id?: string; name?: string; args?: unknown } =>
      toolCall != null && typeof toolCall === "object"
  );
}

function jsonishEqual(previous: unknown, next: unknown): boolean {
  return jsonishEqualAtDepth(previous, next, 0);
}

function jsonishEqualAtDepth(
  previous: unknown,
  next: unknown,
  depth: number
): boolean {
  if (Object.is(previous, next)) return true;
  if (previous == null || next == null) return false;
  if (typeof previous !== "object" || typeof next !== "object") return false;
  if (depth >= 4) return false;

  if (Array.isArray(previous) || Array.isArray(next)) {
    if (!Array.isArray(previous) || !Array.isArray(next)) return false;
    if (previous.length !== next.length) return false;
    for (let i = 0; i < previous.length; i += 1) {
      if (!jsonishEqualAtDepth(previous[i], next[i], depth + 1)) return false;
    }
    return true;
  }

  const previousRecord = previous as Record<string, unknown>;
  const nextRecord = next as Record<string, unknown>;
  const previousKeys = Object.keys(previousRecord).filter(
    (key) => typeof previousRecord[key] !== "function"
  );
  const nextKeys = Object.keys(nextRecord).filter(
    (key) => typeof nextRecord[key] !== "function"
  );
  if (previousKeys.length !== nextKeys.length) return false;

  for (const key of previousKeys) {
    if (!Object.prototype.hasOwnProperty.call(nextRecord, key)) return false;
    if (!jsonishEqualAtDepth(previousRecord[key], nextRecord[key], depth + 1)) {
      return false;
    }
  }
  return true;
}
