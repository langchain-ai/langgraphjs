import { lookup } from "node:dns";
import { get as httpGet, type IncomingMessage } from "node:http";
import { get as httpsGet } from "node:https";
import { BlockList, isIP } from "node:net";
import {
  BaseMessage,
  isAIMessage,
  SystemMessage,
  ToolMessage,
} from "@langchain/core/messages";
import { RunnableLambda } from "@langchain/core/runnables";
import {
  isCloudMetadata,
  isPrivateIp,
  validateSafeUrl,
} from "@langchain/core/utils/ssrf";
import { LangGraphRunnableConfig } from "@langchain/langgraph";
import { ChatOpenAI } from "@langchain/openai";
import {
  CUAEnvironment,
  CUAState,
  getConfigurationWithDefaults,
} from "../types.js";
import { getToolOutputs, isComputerCallToolMessage } from "../utils.js";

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

const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
const IMAGE_TIMEOUT_MS = 10_000;
const MAX_IMAGE_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const GLOBAL_UNICAST_IPV6 = new BlockList();
GLOBAL_UNICAST_IPV6.addSubnet("2000::", 3, "ipv6");
const NON_PUBLIC_IPV4 = new BlockList();
NON_PUBLIC_IPV4.addSubnet("100.64.0.0", 10);
NON_PUBLIC_IPV4.addSubnet("192.0.0.0", 24);
NON_PUBLIC_IPV4.addSubnet("198.18.0.0", 15);
NON_PUBLIC_IPV4.addSubnet("224.0.0.0", 4);
NON_PUBLIC_IPV4.addSubnet("240.0.0.0", 4);

function isBlockedAddress(hostname: string, address: string): boolean {
  return (
    isPrivateIp(address) ||
    isCloudMetadata(hostname, address) ||
    (isIP(address) === 4 && NON_PUBLIC_IPV4.check(address)) ||
    (isIP(address) === 6 && !GLOBAL_UNICAST_IPV6.check(address, "ipv6"))
  );
}

function requestImage(url: URL, signal: AbortSignal): Promise<IncomingMessage> {
  validateSafeUrl(url.href, { allowHttp: true });
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (url.username || url.password || isBlockedAddress(hostname, hostname)) {
    throw new Error("Screenshot URL has a blocked destination or credentials.");
  }

  const get = url.protocol === "https:" ? httpsGet : httpGet;
  return new Promise((resolve, reject) => {
    get(
      url,
      {
        signal,
        agent: false,
        lookup: (host, options, callback) => {
          lookup(host, { ...options, all: true }, (error, addresses) => {
            if (error) {
              callback(error, "");
              return;
            }
            const firstAddress = addresses[0];
            if (
              !firstAddress ||
              addresses.some(({ address }) => isBlockedAddress(host, address))
            ) {
              callback(
                new Error(
                  "Screenshot host did not resolve to a public address."
                ),
                ""
              );
            } else if (options.all) {
              callback(null, addresses);
            } else {
              callback(null, firstAddress.address, firstAddress.family);
            }
          });
        },
      },
      resolve
    ).once("error", reject);
  });
}

async function imageUrlToBase64(imageUrl: URL): Promise<string> {
  const signal = AbortSignal.timeout(IMAGE_TIMEOUT_MS);
  let url = imageUrl;
  for (let redirects = 0; ; redirects += 1) {
    const response = await requestImage(url, signal);
    const status = response.statusCode ?? 0;
    if (REDIRECT_STATUSES.has(status)) {
      response.destroy();
      if (!response.headers.location || redirects === MAX_IMAGE_REDIRECTS) {
        throw new Error(
          "Screenshot request exceeded its redirect limit or is missing a redirect destination."
        );
      }
      url = new URL(response.headers.location, url);
      continue;
    }
    if (
      status < 200 ||
      status >= 300 ||
      Number(response.headers["content-length"]) > MAX_IMAGE_BYTES
    ) {
      response.destroy();
      throw new Error(
        "Screenshot response was unsuccessful or exceeded the byte limit."
      );
    }

    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response) {
      size += chunk.length;
      if (size > MAX_IMAGE_BYTES) {
        response.destroy();
        throw new Error("Screenshot response exceeded the byte limit.");
      }
      chunks.push(chunk);
    }
    return `data:image/png;base64,${Buffer.concat(chunks, size).toString("base64")}`;
  }
}

function getPrecedingComputerCall(
  message: BaseMessage | undefined,
  previous: BaseMessage | undefined
) {
  if (
    message &&
    isComputerCallToolMessage(message) &&
    previous &&
    isAIMessage(previous) &&
    getToolOutputs(previous)?.some(
      ({ call_id }) => call_id === message.tool_call_id
    )
  ) {
    return { message, previous };
  }
  return undefined;
}

const formatToolMessage = RunnableLambda.from(
  async ({
    message,
    previous,
  }: {
    message: BaseMessage;
    previous: BaseMessage | undefined;
  }) => {
    const call = getPrecedingComputerCall(message, previous);
    if (!call || typeof call.message.content !== "string") {
      return message;
    }

    let url: URL;
    try {
      url = new URL(call.message.content);
    } catch {
      return message;
    }
    if (url.protocol === "data:") {
      return message;
    }
    return new ToolMessage({
      ...call.message,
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

  const lastIndex = state.messages.length - 1;
  const lastCall = getPrecedingComputerCall(
    state.messages[lastIndex],
    state.messages[lastIndex - 1]
  );
  const responseId = lastCall?.previous.response_metadata.id;
  const previousResponseId =
    !configuration.zdrEnabled && typeof responseId === "string"
      ? responseId
      : undefined;

  const model = new ChatOpenAI({
    model: "computer-use-preview",
    useResponsesApi: true,
  }).bindTools(
    [
      {
        type: "computer_use_preview",
        display_width: DEFAULT_DISPLAY_WIDTH,
        display_height: DEFAULT_DISPLAY_HEIGHT,
        environment: _getOpenAIEnvFromStateEnv(configuration.environment),
      },
    ],
    {
      truncation: "auto",
      previous_response_id: previousResponseId,
    }
  );

  if (lastCall && previousResponseId) {
    const formattedMessage = await formatToolMessage.invoke(lastCall);
    return { messages: await model.invoke([formattedMessage]) };
  }

  const formattedMessages = await Promise.all(
    state.messages.map((message, index) =>
      formatToolMessage.invoke({ message, previous: state.messages[index - 1] })
    )
  );
  const prompt = _promptToSysMessage(configuration.prompt);
  return {
    messages: await model.invoke([
      ...(prompt ? [prompt] : []),
      ...formattedMessages,
    ]),
  };
}
