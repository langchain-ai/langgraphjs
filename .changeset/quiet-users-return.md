---
"@langchain/langgraph-checkpoint-postgres": patch
---

`PostgresStore` accepts `%`, `_` and `\` in namespace labels again, so ids such as `user_123` work and items saved under them before 1.0.3 can be read and deleted. Searches and listings match these characters literally.
