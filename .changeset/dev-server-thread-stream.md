---
"@langchain/langgraph-api": minor
---

`GET /threads/:thread_id/stream` streams every run of a thread as it happens, with a `metadata` event `status: "run_done"` once a run's status is written. It takes `stream_mode=lifecycle` (or `run_modes`, the default) and resumes from `Last-Event-ID` within `RESUMABLE_STREAM_TTL_SECONDS` (120 by default), sending a `gap` event when it can't. CORS exposes `Location`, where a client resumes, and adds it to a config's `expose_headers`. Run joins take `checkpoint_id` and send only what the run streamed after that checkpoint. Run streams and joins take `namespace`, repeated, to send only the conversations a client shows, and `/info` reports `flags.stream_namespaces`.
