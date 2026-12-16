import {
  AIMessageChunk,
  BaseMessage,
  SystemMessage,
  ToolMessage,
} from "@langchain/core/messages";
import { RunnableLambda } from "@langchain/core/runnables";
import { LangGraphRunnableConfig } from "@langchain/langgraph";
import { ChatOpenAI } from "@langchain/openai";
import {
  CUAEnvironment,
  CUAState,
  getConfigurationWithDefaults,
} from "../types.js";
import { isComputerCallToolMessage } from "../utils.js";
import { imageUrlToBase64 } from "./download-screenshot.js";

const _getOpenAIEnvFromStateEnv = (env: CUAEnvironment) => {
  switch (env) {
    case "web":
      return "browser";
    case "ubuntu":
      return "ubuntu";
    case "windows":
      return "windows";
    default:
      throw new Error(`Invalid environment: ${env}`);
  }
};

const conditionallyUpdateToolMessageContentRunnable = RunnableLambda.from(
  async (message: BaseMessage): Promise<BaseMessage> => {
    if (
      !isComputerCallToolMessage(message) ||
      typeof message.content !== "string"
    ) {
      return message;
    }

    let url: URL;
    try {
      url = new URL(message.content);
    } catch {
      return message;
    }
    if (url.protocol === "data:") {
      return message;
    }
    return new ToolMessage({
      ...message,
      content: await imageUrlToBase64(url),
    });
  }
).withConfig({ runName: "conditionally-update-tool-message-content" });

// Scrapybara does not allow for configuring this. Must use a hardcoded value.
const DEFAULT_DISPLAY_WIDTH = 1024;
const DEFAULT_DISPLAY_HEIGHT = 768;

const _promptToSysMessage = (prompt: string | SystemMessage | undefined) => {
  if (typeof prompt === "string") {
    return { role: "system", content: prompt };
  }
  return prompt;
};

/**
 * Invokes the computer preview model with the given messages.
 *
 * @param {CUAState} state - The current state of the thread.
 * @param {LangGraphRunnableConfig} config - The configuration to use.
 * @returns {Promise<CUAUpdate>} - The updated state with the model's response.
 */
export async function callModel(
  state: CUAState,
  config: LangGraphRunnableConfig
) {
  const configuration = getConfigurationWithDefaults(config);

  const lastMessage = state.messages[state.messages.length - 1];
  let previousResponseId: string | undefined;
  const isLastMessageComputerCallOutput =
    isComputerCallToolMessage(lastMessage);
  if (isLastMessageComputerCallOutput && !configuration.zdrEnabled) {
    // Assume if the last message is a tool message, the second to last will be an AI message
    const secondToLast = state.messages[state.messages.length - 2];
    previousResponseId = secondToLast.response_metadata.id;
  }

  const model = new ChatOpenAI({
    model: "computer-use-preview",
    useResponsesApi: true,
  })
    .bindTools([
      {
        type: "computer_use_preview",
        display_width: DEFAULT_DISPLAY_WIDTH,
        display_height: DEFAULT_DISPLAY_HEIGHT,
        environment: _getOpenAIEnvFromStateEnv(configuration.environment),
      },
    ])
    .bind({
      truncation: "auto",
      previous_response_id: previousResponseId,
    });

  /** @inline */
  type AIMessageChunkOpenAI = AIMessageChunk & {
    additional_kwargs: {
      tool_outputs?: {
        call_id: string;
        action: { type: string; display_width: number; display_height: number };
      }[];
    };
  };

  let response: AIMessageChunkOpenAI;
  if (isLastMessageComputerCallOutput && !configuration.zdrEnabled) {
    const formattedMessage =
      await conditionallyUpdateToolMessageContentRunnable.invoke(lastMessage);
    response = (await model.invoke([formattedMessage])) as AIMessageChunkOpenAI;
  } else {
    const formattedMessagesPromise = state.messages.map((m) =>
      conditionallyUpdateToolMessageContentRunnable.invoke(m)
    );
    const prompt = _promptToSysMessage(configuration.prompt);
    response = (await model.invoke([
      ...(prompt ? [prompt] : []),
      ...(await Promise.all(formattedMessagesPromise)),
    ])) as AIMessageChunkOpenAI;
  }

  return {
    messages: response,
  };
}
