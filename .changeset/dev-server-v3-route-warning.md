---
"@langchain/langgraph-api": patch
---

Log a warning when a client calls one of the deprecated thread stream routes: `POST /threads/:thread_id/stream/events`, the WebSocket on that path, or `POST /threads/:thread_id/commands`. The dev server and the embed server log it at most once an hour per route. `@langchain/react` 1.x apps call these routes and should upgrade to `@langchain/react` 2.0. `@langchain/vue`, `@langchain/svelte` and `@langchain/angular` 1.x apps call them too and should move to the package's `lts` line (0.4.x). Other clients should stream runs with `POST /threads/:thread_id/runs/stream` and rejoin with `GET /threads/:thread_id/stream`, or on the embed server, which has no thread stream, with `GET /threads/:thread_id/runs/:run_id/stream`.
