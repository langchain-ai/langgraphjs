/**
 * Stock `AgentServerAdapter` implementation for "point `useStream` at a
 * single HTTP endpoint that speaks the v2 protocol" deployments.
 *
 * Internally delegates to the appropriate built-in transport:
 *  - `new HttpAgentServerAdapter({ apiUrl, threadId })`      → SSE
 *  - `new HttpAgentServerAdapter({ apiUrl, threadId, webSocketFactory })`
 *    → WebSocket
 *
 * Keeps the user-facing import surface small: callers only ever import
 * `HttpAgentServerAdapter` from `@langchain/langgraph-sdk` instead of
 * knowing the two wire-specific class names. The class is deliberately
 * thin — it forwards every method on {@link AgentServerAdapter} to the
 * delegate it picked at construction time.
 *
 * See `plan-custom-transport.md` §4.3 for motivation.
 */
import type {
  AgentServerAdapter,
  EventStreamHandle,
  TransportAdapter,
} from "../transport.js";
import type {
  Command,
  CommandResponse,
  ErrorResponse,
  Message,
  SubscribeParams,
} from "@langchain/protocol";
import type { AsyncCaller } from "../../../utils/async_caller.js";
import { ProtocolSseTransportAdapter } from "./http.js";
import { ProtocolWebSocketTransportAdapter } from "./websocket.js";
import type {
  HeaderValue,
  ProtocolRequestHook,
  ProtocolTransportPaths,
} from "./types.js";

export interface HttpAgentServerAdapterOptions {
  apiUrl: string;
  /**
   * Thread this adapter targets. Optional: omit to construct an unbound
   * adapter and let the framework bind it via {@link HttpAgentServerAdapter.setThreadId}
   * (`client.threads.stream` does this) — e.g. lazy thread creation, where
   * the id is only known after the first `submit()`.
   */
  threadId?: string;
  /** Auth / tenant / diagnostic headers applied to every request. */
  defaultHeaders?: Record<string, HeaderValue>;
  /** Per-request hook for last-mile header mutation. */
  onRequest?: ProtocolRequestHook;
  /** Override the default `/threads/:threadId/...` protocol paths. */
  paths?: ProtocolTransportPaths;
  /**
   * Optional `fetch` override, forwarded to the SSE transport. Useful
   * for auth proxies, Next.js route handlers, or tests with injected
   * mocks. Ignored when `webSocketFactory` is also supplied.
   */
  fetch?: typeof fetch;
  /**
   * Retries and concurrency for SSE/command HTTP. When omitted, requests
   * use raw `fetch` with no automatic retries (same as constructing
   * {@link ProtocolSseTransportAdapter} without this option).
   */
  asyncCaller?: AsyncCaller;
  /**
   * Optional WebSocket factory. Supplying it flips the adapter into
   * WebSocket mode — SSE is bypassed entirely.
   */
  webSocketFactory?: (url: string) => WebSocket;
}

/**
 * @deprecated A transport for `client.threads.stream()`, removed with it in
 * the next major. Use `client.runs.stream()` against an Agent Server, or
 * `FetchStreamTransport` from `@langchain/langgraph-sdk/ui` for a backend of
 * your own. `@langchain/react`, `@langchain/vue`, `@langchain/svelte` and
 * `@langchain/angular` 1.x export it as a custom transport: move React to
 * 2.0. Vue, Svelte and Angular are no longer maintained, so move those apps
 * to `client.runs.stream()`. See
 * https://docs.langchain.com/oss/javascript/migrate/event-streaming
 */
export class HttpAgentServerAdapter implements AgentServerAdapter {
  threadId: string;

  readonly apiUrl: string;

  readonly #delegate: TransportAdapter;

  /**
   * Thread-state reads are SSE-only. WebSocket delegates omit this so
   * {@link StreamController} falls back to `client.threads.getState()`.
   */
  getState?: NonNullable<AgentServerAdapter["getState"]>;

  constructor(options: HttpAgentServerAdapterOptions) {
    this.threadId = options.threadId ?? "";
    this.apiUrl = options.apiUrl;
    this.#delegate =
      options.webSocketFactory != null
        ? new ProtocolWebSocketTransportAdapter({
            apiUrl: options.apiUrl,
            threadId: options.threadId,
            defaultHeaders: options.defaultHeaders,
            onRequest: options.onRequest,
            paths: options.paths,
            webSocketFactory: options.webSocketFactory,
          })
        : new ProtocolSseTransportAdapter({
            apiUrl: options.apiUrl,
            threadId: options.threadId,
            defaultHeaders: options.defaultHeaders,
            onRequest: options.onRequest,
            fetch: options.fetch,
            asyncCaller: options.asyncCaller,
            paths: options.paths,
          });

    if (options.webSocketFactory == null) {
      const sse = this.#delegate as ProtocolSseTransportAdapter;
      this.getState = sse.getState.bind(sse);
    }
  }

  /** {@inheritDoc TransportAdapter.setThreadId} */
  setThreadId(threadId: string): void {
    this.threadId = threadId;
    this.#delegate.setThreadId?.(threadId);
  }

  open(): Promise<void> {
    return this.#delegate.open();
  }

  send(command: Command): Promise<CommandResponse | ErrorResponse | void> {
    return this.#delegate.send(command);
  }

  events(): AsyncIterable<Message> {
    return this.#delegate.events();
  }

  openEventStream(params: SubscribeParams): EventStreamHandle {
    if (this.#delegate.openEventStream == null) {
      throw new Error(
        "HttpAgentServerAdapter delegate does not support openEventStream (WebSocket path)."
      );
    }
    return this.#delegate.openEventStream(params);
  }

  close(): Promise<void> {
    return this.#delegate.close();
  }
}
