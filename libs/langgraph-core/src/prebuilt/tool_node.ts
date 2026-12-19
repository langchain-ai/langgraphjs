import {
  BaseMessage,
  AIMessage,
  isBaseMessage,
  isAIMessage,
  ToolMessage,
} from "@langchain/core/messages";
import { mergeConfigs, RunnableToolLike } from "@langchain/core/runnables";
import { AsyncLocalStorageProviderSingleton } from "@langchain/core/singletons";
import {
  DynamicTool,
  StructuredToolInterface,
  type ToolRuntime,
} from "@langchain/core/tools";
import type { ToolCall } from "@langchain/core/messages/tool";
import { RunnableCallable } from "../utils.js";
import { MessagesAnnotation } from "../graph/messages_annotation.js";
import { isGraphDrained, isGraphInterrupt } from "../errors.js";
import { END, isCommand, Command, _isSend, Send } from "../constants.js";
import type { LangGraphRunnableConfig } from "../pregel/runnable_types.js";

export type ToolNodeOptions = {
  name?: string;
  tags?: string[];
  handleToolErrors?: boolean;
};

const isBaseMessageArray = (input: unknown): input is BaseMessage[] =>
  Array.isArray(input) && input.every(isBaseMessage);

const getCommandMessages = (command: Command): BaseMessage[] | undefined => {
  const update = command.update;
  if (update == null || Array.isArray(update) || !("messages" in update)) {
    return undefined;
  }

  return Array.isArray(update.messages)
    ? (update.messages as BaseMessage[])
    : undefined;
};

const hasCommandMessages = (command: Command): boolean => {
  const update = command.update;
  return update != null && !Array.isArray(update) && "messages" in update;
};

const isMessagesState = (
  input: unknown
): input is { messages: BaseMessage[] } =>
  typeof input === "object" &&
  input != null &&
  "messages" in input &&
  isBaseMessageArray(input.messages);

const isSendInput = (input: unknown): input is { lg_tool_call: ToolCall } =>
  typeof input === "object" && input != null && "lg_tool_call" in input;

/**
 * A node that runs the tools requested in the last AIMessage. It can be used
 * either in StateGraph with a "messages" key or in MessageGraph. If multiple
 * tool calls are requested, they will be run in parallel. The output will be
 * a list of ToolMessages, one for each tool call.
 *
 * @example
 * ```ts
 * import { ToolNode } from "@langchain/langgraph/prebuilt";
 * import { tool } from "@langchain/core/tools";
 * import { z } from "zod";
 * import { AIMessage } from "@langchain/core/messages";
 *
 * const getWeather = tool((input) => {
 *   if (["sf", "san francisco"].includes(input.location.toLowerCase())) {
 *     return "It's 60 degrees and foggy.";
 *   } else {
 *     return "It's 90 degrees and sunny.";
 *   }
 * }, {
 *   name: "get_weather",
 *   description: "Call to get the current weather.",
 *   schema: z.object({
 *     location: z.string().describe("Location to get the weather for."),
 *   }),
 * });
 *
 * const tools = [getWeather];
 * const toolNode = new ToolNode(tools);
 *
 * const messageWithSingleToolCall = new AIMessage({
 *   content: "",
 *   tool_calls: [
 *     {
 *       name: "get_weather",
 *       args: { location: "sf" },
 *       id: "tool_call_id",
 *       type: "tool_call",
 *     }
 *   ]
 * })
 *
 * await toolNode.invoke({ messages: [messageWithSingleToolCall] });
 * // Returns tool invocation responses as:
 * // { messages: ToolMessage[] }
 * ```
 *
 * @example
 * ```ts
 * import {
 *   StateGraph,
 *   MessagesAnnotation,
 * } from "@langchain/langgraph";
 * import { ToolNode } from "@langchain/langgraph/prebuilt";
 * import { tool } from "@langchain/core/tools";
 * import { z } from "zod";
 * import { ChatAnthropic } from "@langchain/anthropic";
 *
 * const getWeather = tool((input) => {
 *   if (["sf", "san francisco"].includes(input.location.toLowerCase())) {
 *     return "It's 60 degrees and foggy.";
 *   } else {
 *     return "It's 90 degrees and sunny.";
 *   }
 * }, {
 *   name: "get_weather",
 *   description: "Call to get the current weather.",
 *   schema: z.object({
 *     location: z.string().describe("Location to get the weather for."),
 *   }),
 * });
 *
 * const tools = [getWeather];
 * const modelWithTools = new ChatAnthropic({
 *   model: "claude-3-haiku-20240307",
 *   temperature: 0
 * }).bindTools(tools);
 *
 * const toolNodeForGraph = new ToolNode(tools)
 *
 * const shouldContinue = (state: typeof MessagesAnnotation.State) => {
 *   const { messages } = state;
 *   const lastMessage = messages[messages.length - 1];
 *   if ("tool_calls" in lastMessage && Array.isArray(lastMessage.tool_calls) && lastMessage.tool_calls?.length) {
 *     return "tools";
 *   }
 *   return "__end__";
 * }
 *
 * const callModel = async (state: typeof MessagesAnnotation.State) => {
 *   const { messages } = state;
 *   const response = await modelWithTools.invoke(messages);
 *   return { messages: response };
 * }
 *
 * const graph = new StateGraph(MessagesAnnotation)
 *   .addNode("agent", callModel)
 *   .addNode("tools", toolNodeForGraph)
 *   .addEdge("__start__", "agent")
 *   .addConditionalEdges("agent", shouldContinue)
 *   .addEdge("tools", "agent")
 *   .compile();
 *
 * const inputs = {
 *   messages: [{ role: "user", content: "what is the weather in SF?" }],
 * };
 *
 * const stream = await graph.stream(inputs, {
 *   streamMode: "values",
 * });
 *
 * for await (const { messages } of stream) {
 *   console.log(messages);
 * }
 * // Returns the messages in the state at each step of execution
 * ```
 *
 * ### Accessing graph state and runtime context from tools
 *
 * Tools executed by a `ToolNode` only receive the arguments produced by the
 * model. To give a tool access to the surrounding graph state or other runtime
 * context, read them from the {@link ToolRuntime} that is passed as the
 * second argument to every tool:
 *
 * - `runtime.state` — the input the `ToolNode` was invoked with. When the
 *   `ToolNode` runs as a graph node (e.g. inside `createReactAgent`), this is
 *   the current graph state. This works in any runtime, including web browsers,
 *   because it does not rely on `node:async_hooks`/`AsyncLocalStorage`.
 * - `runtime.config`, `runtime.context`, `runtime.store`, etc. — other
 *   run-scoped values.
 *
 * @example
 * ```ts
 * import { ToolNode } from "@langchain/langgraph/prebuilt";
 * import { StateGraph, MessagesZodState } from "@langchain/langgraph";
 * import { tool, type ToolRuntime } from "@langchain/core/tools";
 * import { z } from "zod";
 *
 * // Define the graph state with a Zod schema. The extra `userId` key becomes
 * // part of the state that the ToolNode forwards to its tools via `runtime.state`.
 * const AgentState = z.object({
 *   ...MessagesZodState.shape,
 *   userId: z.string(),
 * });
 *
 * const getUserInfo = tool(
 *   async (_input, runtime: ToolRuntime<typeof AgentState>) => {
 *     // Read the current graph state directly from the second argument.
 *     const userId = runtime.state.userId;
 *     return userId === "user_123" ? "User is John Smith" : "Unknown user";
 *   },
 *   {
 *     name: "get_user_info",
 *     description: "Look up user info.",
 *     schema: z.object({}),
 *   }
 * );
 *
 * // Wire the ToolNode into a StateGraph that uses `AgentState`. Because the
 * // node runs with the graph state as its input, the tool can read `userId`.
 * const graph = new StateGraph(AgentState)
 *   .addNode("tools", new ToolNode([getUserInfo]))
 *   .addEdge("__start__", "tools")
 *   .compile();
 *
 * await graph.invoke({ messages: [...], userId: "user_123" });
 * ```
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class ToolNode<T = any> extends RunnableCallable<T, T> {
  tools: (StructuredToolInterface | DynamicTool | RunnableToolLike)[];

  handleToolErrors = true;

  trace = false;

  constructor(
    tools: (StructuredToolInterface | DynamicTool | RunnableToolLike)[],
    options?: ToolNodeOptions
  ) {
    const { name, tags, handleToolErrors } = options ?? {};
    super({ name, tags, func: (input, config) => this.run(input, config) });
    this.tools = tools;
    this.handleToolErrors = handleToolErrors ?? this.handleToolErrors;
  }

  protected async runTool(
    call: ToolCall,
    nodeConfig: LangGraphRunnableConfig,
    state: unknown
  ): Promise<ToolMessage | Command> {
    /**
     * The tool runs with its call's id in its metadata, as `lc_tool_call_id`,
     * so the runs it traces and the graphs it runs carry the id, and
     * checkpointers that copy config metadata store it. A call without an id
     * sets it to `undefined`, so they don't name an outer call. The tool runs
     * in this config's async context too, so a graph it runs without passing
     * its config on still gets the id.
     */
    const config = mergeConfigs<LangGraphRunnableConfig>(nodeConfig, {
      metadata: { lc_tool_call_id: call.id },
    });
    const tool = this.tools.find((tool) => tool.name === call.name);
    try {
      if (tool === undefined) {
        throw new Error(`Tool "${call.name}" not found.`);
      }
      const toolCall = { ...call, type: "tool_call" } as ToolCall;
      const runtime: ToolRuntime = {
        ...config,
        state,
        toolCallId: call.id ?? "",
        config,
        context: config.context,
        store: (config.store as ToolRuntime["store"] | undefined) ?? null,
        writer: config.writer ?? config.configurable?.writer ?? null,
      };
      const output = await AsyncLocalStorageProviderSingleton.runWithConfig(
        config,
        () => tool.invoke(toolCall, runtime)
      );

      if (
        (isBaseMessage(output) && output.getType() === "tool") ||
        isCommand(output)
      ) {
        return output as ToolMessage | Command;
      }

      return new ToolMessage({
        status: "success",
        name: tool.name,
        content: typeof output === "string" ? output : JSON.stringify(output),
        tool_call_id: call.id!,
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } catch (e: any) {
      if (!this.handleToolErrors) throw e;

      if (isGraphInterrupt(e) || isGraphDrained(e)) {
        // `NodeInterrupt` errors are a breakpoint to bring a human into the loop,
        // and a drain stops the run to resume it later. Neither is recoverable
        // by the agent, so neither is fed back: re-throw them even when
        // `handleToolErrors = true`.
        throw e;
      }

      return new ToolMessage({
        status: "error",
        content: `Error: ${e.message}\n Please fix your mistakes.`,
        name: call.name,
        tool_call_id: call.id ?? "",
      });
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected async run(
    input: unknown,
    config: LangGraphRunnableConfig
  ): Promise<T> {
    let outputs: (ToolMessage | Command)[];

    if (isSendInput(input)) {
      // Drop the internal `lg_tool_call` routing key so tools only see state.
      const { lg_tool_call: toolCall, ...state } = input as {
        lg_tool_call: ToolCall;
      } & Record<string, unknown>;
      outputs = [await this.runTool(toolCall, config, state)];
    } else {
      let messages: BaseMessage[];
      if (isBaseMessageArray(input)) {
        messages = input;
      } else if (isMessagesState(input)) {
        messages = input.messages;
      } else {
        throw new Error(
          "ToolNode only accepts BaseMessage[] or { messages: BaseMessage[] } as input."
        );
      }

      const toolMessageIds: Set<string> = new Set(
        messages
          .filter((msg) => msg.getType() === "tool")
          .map((msg) => (msg as ToolMessage).tool_call_id)
      );

      let aiMessage: AIMessage | undefined;
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        const message = messages[i];
        if (isAIMessage(message)) {
          aiMessage = message;
          break;
        }
      }

      if (aiMessage == null || !isAIMessage(aiMessage)) {
        throw new Error("ToolNode only accepts AIMessages as input.");
      }

      outputs = await Promise.all(
        aiMessage.tool_calls
          ?.filter((call) => call.id == null || !toolMessageIds.has(call.id))
          .map((call) => this.runTool(call, config, input)) ?? []
      );
    }

    // Preserve existing behavior for non-command tool outputs for backwards compatibility
    if (!outputs.some(isCommand)) {
      return (Array.isArray(input) ? outputs : { messages: outputs }) as T;
    }

    // Handle mixed Command and non-Command outputs
    const combinedOutputs: (
      | { messages: BaseMessage[] }
      | BaseMessage[]
      | Command
    )[] = [];
    const hasNonToolMessages = outputs.some((output) => {
      if (!isCommand(output)) {
        return false;
      }

      return (
        getCommandMessages(output)?.some(
          (message: BaseMessage) =>
            message.getType() !== "tool" && message.getType() !== "remove"
        ) ?? false
      );
    });
    const toolMessages: ToolMessage[] = [];
    const otherMessages: BaseMessage[] = [];
    const processedCommands: Command[] = [];
    let parentCommand: Command | null = null;

    for (const output of outputs) {
      if (isCommand(output)) {
        let command = output;
        const messages = getCommandMessages(output);
        if (hasNonToolMessages && messages) {
          toolMessages.push(
            ...messages.filter(
              (message): message is ToolMessage => message.getType() === "tool"
            )
          );
          otherMessages.push(
            ...messages.filter(
              (message) =>
                message.getType() !== "tool" && message.getType() !== "remove"
            )
          );
          const retainedMessages = messages.filter(
            (message) => message.getType() === "remove"
          );
          command = new Command({
            graph: output.graph,
            goto: output.goto,
            resume: output.resume,
            update: {
              ...output.update,
              ...(retainedMessages.length > 0 || hasCommandMessages(output)
                ? { messages: retainedMessages }
                : {}),
            },
          });
        }

        if (
          command.graph === Command.PARENT &&
          Array.isArray(command.goto) &&
          command.goto.every((send) => _isSend(send))
        ) {
          if (parentCommand) {
            (parentCommand.goto as Send[]).push(...(command.goto as Send[]));
          } else {
            parentCommand = new Command({
              graph: Command.PARENT,
              goto: command.goto,
            });
          }
        } else {
          if (hasNonToolMessages) {
            processedCommands.push(command);
          } else {
            combinedOutputs.push(output);
          }
        }
      } else {
        if (hasNonToolMessages) {
          toolMessages.push(output);
        } else {
          combinedOutputs.push(
            Array.isArray(input) ? [output] : { messages: [output] }
          );
        }
      }
    }

    if (hasNonToolMessages) {
      if (toolMessages.length > 0) {
        combinedOutputs.push(
          Array.isArray(input) ? toolMessages : { messages: toolMessages }
        );
      }
      combinedOutputs.push(...processedCommands);
      if (otherMessages.length > 0) {
        combinedOutputs.push(
          Array.isArray(input) ? otherMessages : { messages: otherMessages }
        );
      }
    }

    if (parentCommand) {
      combinedOutputs.push(parentCommand);
    }

    return combinedOutputs as T;
  }
}

/**
 * A conditional edge function that determines whether to route to a tools node or end the graph.
 *
 * This function is designed to be used as a conditional edge in a LangGraph state graph to implement
 * the common pattern of checking if an AI message contains tool calls that need to be executed.
 *
 * @param state - The current state of the graph, which can be either:
 *   - An array of `BaseMessage` objects, where the last message is checked for tool calls
 *   - A state object conforming to `MessagesAnnotation.State`, which contains a `messages` array
 *
 * @returns A string indicating the next node to route to:
 *   - `"tools"` - If the last message contains tool calls that need to be executed
 *   - `END` - If there are no tool calls, indicating the graph should terminate
 *
 * @example
 * ```typescript
 * import { StateGraph, MessagesAnnotation, END, START } from "@langchain/langgraph";
 * import { ToolNode, toolsCondition } from "@langchain/langgraph/prebuilt";
 *
 * const graph = new StateGraph(MessagesAnnotation)
 *   .addNode("agent", agentNode)
 *   .addNode("tools", new ToolNode([searchTool, calculatorTool]))
 *   .addEdge(START, "agent")
 *   .addConditionalEdges("agent", toolsCondition, ["tools", END])
 *   .addEdge("tools", "agent")
 *   .compile();
 * ```
 *
 * @remarks
 * The function checks the last message in the state for the presence of `tool_calls`.
 * If the message is an `AIMessage` with one or more tool calls, it returns `"tools"`,
 * indicating that the graph should route to a tools node (typically a `ToolNode`) to
 * execute those tool calls. Otherwise, it returns `END` to terminate the graph execution.
 *
 * This is a common pattern in agentic workflows where an AI model decides whether to
 * use tools or provide a final response.
 */
export function toolsCondition(
  state: BaseMessage[] | typeof MessagesAnnotation.State
): "tools" | typeof END {
  const message = Array.isArray(state)
    ? state[state.length - 1]
    : state.messages[state.messages.length - 1];

  if (
    message !== undefined &&
    "tool_calls" in message &&
    ((message as AIMessage).tool_calls?.length ?? 0) > 0
  ) {
    return "tools";
  } else {
    return END;
  }
}
