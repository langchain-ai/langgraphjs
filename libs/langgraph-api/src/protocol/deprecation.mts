import type { MiddlewareHandler } from "hono";

import { logger } from "../logging.mjs";

const WARNING_INTERVAL_MS = 60 * 60 * 1000;
const lastWarnedAt = new Map<string, number>();

export const warnDeprecatedRoute = (
  route: string,
  rejoinRoute: string
): MiddlewareHandler => {
  return async (_c, next) => {
    const now = Date.now();
    const last = lastWarnedAt.get(route);
    if (last == null || now - last >= WARNING_INTERVAL_MS) {
      lastWarnedAt.set(route, now);
      logger.warn(
        `A client called ${route}. This route is deprecated and will be removed in a coming release. ` +
          "@langchain/react 1.x apps call it: upgrade them to @langchain/react 2.0 (https://docs.langchain.com/oss/javascript/migrate/react-v2). " +
          "@langchain/vue, @langchain/svelte and @langchain/angular 1.x apps call it too: those packages are no longer maintained, so move the apps to client.runs.stream from @langchain/langgraph-sdk (https://docs.langchain.com/oss/javascript/migrate/event-streaming#stream-from-a-deployment). " +
          `Other clients should stream runs with POST /threads/:thread_id/runs/stream and rejoin with ${rejoinRoute} (https://docs.langchain.com/oss/javascript/migrate/event-streaming).`
      );
    }
    await next();
  };
};
