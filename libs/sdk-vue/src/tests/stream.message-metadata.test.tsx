import { expect, it } from "vitest";
import { render } from "vitest-browser-vue";

import {
  MessageMetadataShape,
  MessageMetadataStream,
} from "./components/MessageMetadataStream.js";
import { apiUrl } from "./test-utils.js";

it("records parentCheckpointId metadata for checkpointed messages", async () => {
  const screen = await render(MessageMetadataStream, { props: { apiUrl } });

  try {
    await screen.getByTestId("submit").click();

    await expect
      .element(screen.getByTestId("loading"))
      .toHaveTextContent("Not loading");

    await expect
      .element(screen.getByTestId("message-0-content"))
      .toHaveTextContent("Hello");

    await expect
      .poll(
        () =>
          screen
            .getByTestId("message-0-parent")
            .element()
            .textContent?.trim() ?? "",
        { timeout: 5_000 },
      )
      .not.toBe("none");

    await screen.getByTestId("select-message-1").click();

    await expect
      .element(screen.getByTestId("selected-message-index"))
      .toHaveTextContent("1");
    await expect
      .element(screen.getByTestId("selected-message-content"))
      .toHaveTextContent("Hey");
    await expect
      .poll(
        () =>
          screen
            .getByTestId("message-0-parent")
            .element()
            .textContent?.trim() ?? "",
        { timeout: 5_000 },
      )
      .not.toBe("none");
  } finally {
    await screen.unmount();
  }
});

it("gives an object with empty fields for a message with no metadata, and undefined without an id", async () => {
  const screen = await render(MessageMetadataShape, { props: { apiUrl } });

  try {
    await expect
      .element(screen.getByTestId("unknown"))
      .toHaveTextContent("object, parent none");
    await expect
      .element(screen.getByTestId("no-id"))
      .toHaveTextContent("undefined");
  } finally {
    await screen.unmount();
  }
});
