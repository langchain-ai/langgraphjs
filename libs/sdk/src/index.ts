export { Client, getApiKey } from "./client.js";
export type { ClientConfig, RequestHook } from "./client.js";

export {
  ProtocolError,
  ThreadStream,
  SubscriptionHandle,
  MessageAssembler,
  MediaAssembler,
  MediaAssemblyError,
  ProtocolSseTransportAdapter,
  ProtocolWebSocketTransportAdapter,
  HttpAgentServerAdapter,
} from "./client.js";

// Public HTTP error class and type guard. Use `HTTPError.isInstance(err)`
// or the free-standing `isHTTPError(err)` to narrow errors thrown by the
// SDK's HTTP layer without relying on `instanceof` (which breaks across
// SDK module-graph boundaries).
export { HTTPError, isHTTPError } from "./utils/async_caller.js";
export type { HttpAgentServerAdapterOptions } from "./client.js";

export type {
  TransportAdapter,
  AgentServerAdapter,
  AssembledMessage,
  ThreadStreamOptions,
  SessionOrderingState,
  EventSubscription,
  MessageSubscription,
  ThreadExtension,
  ThreadExtensions,
  UnwrapExtension,
  ProtocolRequestHook,
  ProtocolSseTransportOptions,
  ProtocolWebSocketTransportOptions,
  ProtocolTransportPaths,
  AnyMediaHandle,
  AudioMedia,
  FileMedia,
  ImageMedia,
  MediaAssemblerCallbacks,
  MediaAssemblerOptions,
  MediaAssemblyErrorKind,
  MediaBase,
  MediaBlockType,
  VideoMedia,
} from "./client.js";

export type {
  Assistant,
  AssistantBase,
  AssistantGraph,
  AssistantVersion,
  AssistantsSearchResponse,
  Checkpoint,
  Config,
  Cron,
  CronCreateForThreadResponse,
  CronCreateResponse,
  DefaultValues,
  GraphSchema,
  Interrupt,
  Item,
  ListNamespaceResponse,
  Metadata,
  Run,
  SearchItem,
  SearchItemsResponse,
  ServerInfo,
  Thread,
  ThreadSelectField,
  ThreadState,
  ThreadStateSelectField,
  ThreadStatus,
  ThreadTask,
} from "./schema.js";
export { overrideFetchImplementation } from "./singletons/fetch.js";

export type {
  Command,
  OnConflictBehavior,
  RunsInvokePayload,
  ServerRuntime,
  StreamEvent,
} from "./types.js";
export type {
  AIMessage,
  FunctionMessage,
  HumanMessage,
  Message,
  RemoveMessage,
  SystemMessage,
  ToolMessage,
  ToolCallWithResult,
  ToolCallState,
  DefaultToolCall,
  ToolCallFromTool,
  ToolCallsFromTools,
  InferToolOutput,
} from "./types.messages.js";
export type {
  CustomStreamEvent,
  DebugStreamEvent,
  EndStreamEvent,
  ErrorStreamEvent,
  EventsStreamEvent,
  FeedbackStreamEvent,
  LifecycleStreamEvent,
  MessagesStreamEvent,
  MessagesTupleStreamEvent,
  MetadataStreamEvent,
  StreamMode,
  ToolProgress,
  ToolsStreamEvent,
  UpdatesStreamEvent,
  ValuesStreamEvent,
} from "./types.stream.js";
export { NAMESPACE_SEPARATOR, DEFAULT_MESSAGES_KEY } from "./stream/index.js";

export type { BagTemplate } from "./types.template.js";
export type * from "./ui/stream/index.js";

export { StreamError } from "./ui/errors.js";
export { isUnknownInterruptError } from "./stream/refusal.js";
export type {
  StrictResumeRefusal,
  UnknownInterruptError,
} from "./stream/refusal.js";

export type {
  HeadlessToolImplementation,
  AnyHeadlessToolImplementation,
  ToolEvent,
  HeadlessToolInterrupt,
  OnToolCallback,
  FlushPendingHeadlessToolInterruptsOptions,
  HeadlessToolResumeController,
  HeadlessToolResumeCommand,
} from "./headless-tools.js";
export {
  isHeadlessToolInterrupt,
  parseHeadlessToolInterruptPayload,
  filterOutHeadlessToolInterrupts,
  findHeadlessTool,
  executeHeadlessTool,
  handleHeadlessToolInterrupt,
  headlessToolResumeCommand,
  applyHeadlessToolResumeCommand,
  flushPendingHeadlessToolInterrupts,
  scheduleCoalescedHeadlessToolFlush,
} from "./headless-tools.js";
