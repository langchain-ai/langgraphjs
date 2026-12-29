---
"@langchain/langgraph-checkpoint": patch
---

Skip malformed array indices in `InMemoryStore` embedding paths so `chapters[1:3].text` no longer indexes `chapters[1].text`.
