---
"@langchain/langgraph-sdk": patch
---

Deprecate `client.threads.stream()` in JSDoc, with the `ThreadStream` it returns, its transports (`ProtocolSseTransportAdapter`, `ProtocolWebSocketTransportAdapter` and `HttpAgentServerAdapter`), the `streamProtocol` client option and the `@langchain/langgraph-sdk/stream` entry with its `StreamController`. They keep working and are removed in the next major. Use `client.runs.stream()` to start a run and stream it, `client.runs.joinStream()` to join a run's stream, and `client.threads.joinStream()` to follow a thread. The SDK's README and docs now teach `client.runs.stream()`. See https://docs.langchain.com/oss/javascript/migrate/event-streaming
