import { lookup } from "node:dns";
import { get as httpGet, type IncomingMessage } from "node:http";
import { get as httpsGet } from "node:https";
import { BlockList, isIP } from "node:net";
import {
  isCloudMetadata,
  isPrivateIp,
  validateSafeUrl,
} from "@langchain/core/utils/ssrf";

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

export async function imageUrlToBase64(imageUrl: URL): Promise<string> {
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

    if (status < 200 || status >= 300) {
      response.destroy();
      throw new Error(`Screenshot request failed with status ${status}.`);
    }

    const contentLength = Number(response.headers["content-length"]);
    if (Number.isFinite(contentLength) && contentLength > MAX_IMAGE_BYTES) {
      response.destroy();
      throw new Error("Screenshot response exceeded the byte limit.");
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
