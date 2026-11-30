<script lang="ts">
  import type { BaseMessage } from "@langchain/core/messages";
  import {
    useStream,
    useMessageMetadata,
    type MessageMetadata,
  } from "../../index.js";

  interface Props {
    apiUrl: string;
  }

  const { apiUrl }: Props = $props();

  // svelte-ignore state_referenced_locally
  const stream = useStream<{ messages: BaseMessage[] }>({
    assistantId: "agent",
    apiUrl,
  });

  const unknown = useMessageMetadata(stream, "no-such-message");
  const noId = useMessageMetadata(stream, undefined);

  function shape(metadata: MessageMetadata | undefined): string {
    return metadata === undefined
      ? "undefined"
      : `object, parent ${metadata.parentCheckpointId ?? "none"}`;
  }
</script>

<div>
  <div data-testid="unknown">{shape(unknown.current)}</div>
  <div data-testid="no-id">{shape(noId.current)}</div>
</div>
