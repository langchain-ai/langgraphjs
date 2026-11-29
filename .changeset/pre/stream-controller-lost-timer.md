---
"@langchain/langgraph-sdk": patch
---

`useStream` in `@langchain/vue`, `@langchain/svelte` and `@langchain/angular` no longer stays loading for good when other code clears one of the SDK's pending timers, for example a `clearTimeout` given a `requestIdleCallback` id, which can match a live timer's id. The end of a run was handled on one-shot timers that nothing set again. With one cleared, `submit()` never settled and `isLoading` stayed `true`, `onCompleted` never fired, or a submission queued with `multitaskStrategy: "enqueue"` was never sent. That work now runs in a task `clearTimeout` can't cancel, and the run's last values still land before `isLoading` turns `false` or `onCompleted` runs. In a hidden tab, the end of a run also no longer waits on the browser's slowed timers.
