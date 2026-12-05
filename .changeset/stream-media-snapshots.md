---
"@langchain/langgraph-sdk": patch
---

Avoid copying all accumulated media bytes on each inline audio, image, video, or file chunk. Consumers that only stream the chunks or wait for the final blob no longer pay for intermediate byte snapshots.
