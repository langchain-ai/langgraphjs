import { AIMessageChunk, SystemMessage } from "@langchain/core/messages";
import { LangGraphRunnableConfig } from "@langchain/langgraph";
import { ChatOpenAI } from "@langchain/openai";
import {
  CUAEnvironment,
  CUAState,
  getConfigurationWithDefaults,
} from "../types.js";
import { isComputerCallToolMessage } from "../utils.js";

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
  const onlyLatestScreenshot =
    lastMessage &&
    isComputerCallToolMessage(lastMessage) &&
    !configuration.zdrEnabled;
  const messages = onlyLatestScreenshot ? [lastMessage] : state.messages;
  for (const message of messages) {
    if (
      isComputerCallToolMessage(message) &&
      (typeof message.content !== "string" ||
        !/^data:image\/[^;,]+;base64,/i.test(message.content))
    ) {
      throw new Error("Computer-use screenshots must be inline base64 images.");
    }
  }

  const previousResponseId = onlyLatestScreenshot
    ? state.messages[state.messages.length - 2]?.response_metadata.id
    : undefined;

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

  const prompt = onlyLatestScreenshot
    ? undefined
    : _promptToSysMessage(configuration.prompt);
  const response = (await model.invoke([
    ...(prompt ? [prompt] : []),
    ...messages,
  ])) as AIMessageChunkOpenAI;

  return {
    messages: response,
  };
}
