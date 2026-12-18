import {
  Runnable,
  RunnableBinding,
  RunnableBindingArgs,
  RunnableConfig,
  RunnablePassthrough,
  RunnableSequence,
  _coerceToRunnable,
  type RunnableLike,
} from "@langchain/core/runnables";
import { CONFIG_KEY_READ } from "../constants.js";
import { ChannelWrite } from "./write.js";
import { RunnableCallable } from "../utils.js";
import { withoutSiblingFailureSignals } from "./utils/index.js";
import type { CachePolicy, RetryPolicy, TimeoutPolicy } from "./utils/index.js";
import type { TracePolicy } from "@langchain/core/tracers/tracer_langchain";

export class ChannelRead<
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  RunInput = any,
> extends RunnableCallable {
  lc_graph_name = "ChannelRead";

  channel: string | Array<string>;

  fresh: boolean = false;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  mapper?: (args: any) => any;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(
    channel: string | Array<string>,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    mapper?: (args: any) => any,
    fresh: boolean = false
  ) {
    super({
      trace: false,
      func: (_: RunInput, config: RunnableConfig) =>
        ChannelRead.doRead(config, this.channel, this.fresh, this.mapper),
    });
    this.fresh = fresh;
    this.mapper = mapper;
    this.channel = channel;
    this.name = Array.isArray(channel)
      ? `ChannelRead<${channel.join(",")}>`
      : `ChannelRead<${channel}>`;
  }

  static doRead<T = unknown>(
    config: RunnableConfig,
    channel: string | Array<string>,
    fresh: boolean,
    mapper?: (args: unknown) => unknown
  ): T {
    const read: (arg: string | string[], fresh: boolean) => unknown =
      config.configurable?.[CONFIG_KEY_READ];
    if (!read) {
      throw new Error(
        "Runnable is not configured with a read function. Make sure to call in the context of a Pregel process"
      );
    }
    if (mapper) {
      return mapper(read(channel, fresh)) as T;
    } else {
      return read(channel, fresh) as T;
    }
  }
}

const defaultRunnableBound =
  /* #__PURE__ */ new RunnablePassthrough<PregelNodeInputType>();

interface PregelNodeArgs<RunInput, RunOutput> extends Partial<
  RunnableBindingArgs<RunInput, RunOutput>
> {
  channels: Record<string, string> | string[];
  triggers: Array<string>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  mapper?: (args: any) => any;
  writers?: Runnable<RunOutput, unknown>[];
  tags?: string[];
  bound?: Runnable<RunInput, RunOutput>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  kwargs?: Record<string, any>;
  config?: RunnableConfig;
  metadata?: Record<string, unknown>;
  retryPolicy?: RetryPolicy;
  cachePolicy?: CachePolicy;
  timeout?: TimeoutPolicy;
  tracePolicy?: TracePolicy;
  subgraphs?: Runnable[];
  ends?: string[];
  /** Whether this node is an auto-generated node-level error handler. */
  isErrorHandler?: boolean;
  /** Name of the error handler node to run if this node's execution fails. */
  errorHandlerNode?: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type PregelNodeInputType = any;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type PregelNodeOutputType = any;

/**
 * Runs a node's writers as one step after the node body, in order, each
 * getting the previous writer's output.
 *
 * `RunnableSequence` checks the abort signal before each step. With one step
 * per writer, an abort raised by a failing parallel sibling could land after
 * the node's state update was written but before a later writer (a `Command`
 * goto, a conditional edge) ran. The task was then saved with its update but
 * without its goto, and resuming treated it as finished, so the goto target
 * never ran. Keeping the writers in one step means an abort either lands before
 * any write (the task runs again on resume) or after all of them.
 *
 * The writers' signal also leaves out sibling failures: an async conditional
 * edge path is raced against it, so a sibling failing while the path awaits
 * would still split the update from the route. Buffering the writes instead
 * would hide the node's update from the path, which reads it back as fresh
 * state. Run cancellation and step and node timeouts still abort the writers,
 * so work inside the path (e.g. an LLM router) stops with the run.
 */
function combineWriters(writers: Runnable[]): Runnable {
  if (writers.length === 1) return writers[0];
  return new RunnableCallable({
    name: "writers",
    func: async (input: unknown, config: RunnableConfig) => {
      const { signal, dispose } = withoutSiblingFailureSignals(config.signal);
      // Always set a signal, so the task's signal isn't picked up again from
      // the implicit (AsyncLocalStorage) config.
      const writerConfig: RunnableConfig = {
        ...config,
        signal: signal ?? new AbortController().signal,
      };
      try {
        let output = input;
        for (const writer of writers) {
          output = await writer.invoke(output, writerConfig);
        }
        return output;
      } finally {
        dispose?.();
      }
    },
    trace: false,
    recurse: false,
    bindContext: false,
  });
}

export class PregelNode<
  RunInput = PregelNodeInputType,
  RunOutput = PregelNodeOutputType,
> extends RunnableBinding<RunInput, RunOutput, RunnableConfig> {
  lc_graph_name = "PregelNode";

  channels: Record<string, string> | string[];

  triggers: string[] = [];

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  mapper?: (args: any) => any;

  writers: Runnable[] = [];

  bound: Runnable<RunInput, RunOutput> = defaultRunnableBound;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  kwargs: Record<string, any> = {};

  metadata: Record<string, unknown> = {};

  tags: string[] = [];

  retryPolicy?: RetryPolicy;

  cachePolicy?: CachePolicy;

  timeout?: TimeoutPolicy;

  tracePolicy?: TracePolicy;

  subgraphs?: Runnable[];

  ends?: string[];

  isErrorHandler?: boolean;

  errorHandlerNode?: string;

  constructor(fields: PregelNodeArgs<RunInput, RunOutput>) {
    const {
      channels,
      triggers,
      mapper,
      writers,
      bound,
      kwargs,
      metadata,
      retryPolicy,
      cachePolicy,
      timeout,
      tracePolicy,
      tags,
      subgraphs,
      ends,
      isErrorHandler,
      errorHandlerNode,
    } = fields;
    const mergedTags = [
      ...(fields.config?.tags ? fields.config.tags : []),
      ...(tags ?? []),
    ];

    super({
      ...fields,
      bound:
        fields.bound ??
        (defaultRunnableBound as unknown as Runnable<RunInput, RunOutput>),
      config: {
        ...(fields.config ? fields.config : {}),
        tags: mergedTags,
      },
    });

    this.channels = channels;
    this.triggers = triggers;
    this.mapper = mapper;
    this.writers = writers ?? this.writers;
    this.bound = bound ?? this.bound;
    this.kwargs = kwargs ?? this.kwargs;
    this.metadata = metadata ?? this.metadata;
    this.tags = mergedTags;
    this.retryPolicy = retryPolicy;
    this.cachePolicy = cachePolicy;
    this.timeout = timeout;
    this.tracePolicy = tracePolicy;
    this.subgraphs = subgraphs;
    this.ends = ends;
    this.isErrorHandler = isErrorHandler;
    this.errorHandlerNode = errorHandlerNode;
  }

  getWriters(): Array<Runnable> {
    const newWriters = [...this.writers];
    while (
      newWriters.length > 1 &&
      // eslint-disable-next-line no-instanceof/no-instanceof
      newWriters[newWriters.length - 1] instanceof ChannelWrite &&
      // eslint-disable-next-line no-instanceof/no-instanceof
      newWriters[newWriters.length - 2] instanceof ChannelWrite
    ) {
      // we can combine writes if they are consecutive
      // careful to not modify the original writers list or ChannelWrite
      const endWriters = newWriters.slice(-2) as ChannelWrite[];
      const combinedWrites = endWriters[0].writes.concat(endWriters[1].writes);
      newWriters[newWriters.length - 2] = new ChannelWrite(
        combinedWrites,
        endWriters[0].config?.tags
      );
      newWriters.pop();
    }
    return newWriters;
  }

  getNode(): Runnable<RunInput, RunOutput> | undefined {
    const writers = this.getWriters();
    if (this.bound === defaultRunnableBound && writers.length === 0) {
      return undefined;
    } else if (this.bound === defaultRunnableBound && writers.length === 1) {
      return writers[0];
    } else if (this.bound === defaultRunnableBound) {
      return new RunnableSequence({
        first: writers[0],
        middle: writers.slice(1, writers.length - 1),
        last: writers[writers.length - 1],
        omitSequenceTags: true,
        tracePolicy: this.tracePolicy,
      });
    } else if (writers.length > 0) {
      return new RunnableSequence({
        first: this.bound,
        last: combineWriters(writers),
        omitSequenceTags: true,
        tracePolicy: this.tracePolicy,
      });
    } else {
      return this.bound;
    }
  }

  join(channels: Array<string>): PregelNode<RunInput, RunOutput> {
    if (!Array.isArray(channels)) {
      throw new Error("channels must be a list");
    }
    if (typeof this.channels !== "object") {
      throw new Error("all channels must be named when using .join()");
    }

    return new PregelNode<RunInput, RunOutput>({
      channels: {
        ...this.channels,
        ...Object.fromEntries(channels.map((chan) => [chan, chan])),
      },
      triggers: this.triggers,
      mapper: this.mapper,
      writers: this.writers,
      bound: this.bound,
      kwargs: this.kwargs,
      config: this.config,
      retryPolicy: this.retryPolicy,
      cachePolicy: this.cachePolicy,
      timeout: this.timeout,
      tracePolicy: this.tracePolicy,
    });
  }

  pipe<NewRunOutput>(
    coerceable: RunnableLike
  ): PregelNode<RunInput, Exclude<NewRunOutput, Error>> {
    if (ChannelWrite.isWriter(coerceable)) {
      return new PregelNode<RunInput, Exclude<NewRunOutput, Error>>({
        channels: this.channels,
        triggers: this.triggers,
        mapper: this.mapper,
        writers: [...this.writers, coerceable],
        bound: this.bound as unknown as PregelNode<
          RunInput,
          Exclude<NewRunOutput, Error>
        >,
        config: this.config,
        kwargs: this.kwargs,
        retryPolicy: this.retryPolicy,
        cachePolicy: this.cachePolicy,
        timeout: this.timeout,
        tracePolicy: this.tracePolicy,
      });
    } else if (this.bound === defaultRunnableBound) {
      return new PregelNode<RunInput, Exclude<NewRunOutput, Error>>({
        channels: this.channels,
        triggers: this.triggers,
        mapper: this.mapper,
        writers: this.writers,
        bound: _coerceToRunnable<RunInput, NewRunOutput>(coerceable),
        config: this.config,
        kwargs: this.kwargs,
        retryPolicy: this.retryPolicy,
        cachePolicy: this.cachePolicy,
        timeout: this.timeout,
        tracePolicy: this.tracePolicy,
      });
    } else {
      return new PregelNode<RunInput, Exclude<NewRunOutput, Error>>({
        channels: this.channels,
        triggers: this.triggers,
        mapper: this.mapper,
        writers: this.writers,
        bound: this.bound.pipe(coerceable),
        config: this.config,
        kwargs: this.kwargs,
        retryPolicy: this.retryPolicy,
        cachePolicy: this.cachePolicy,
        timeout: this.timeout,
        tracePolicy: this.tracePolicy,
      });
    }
  }
}
