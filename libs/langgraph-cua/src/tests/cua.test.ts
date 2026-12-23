import { test, expect } from "vitest";
import { ToolMessage } from "@langchain/core/messages";
import { Annotation } from "@langchain/langgraph";
import { CUAState, CUAUpdate } from "../types.js";
import { createCua } from "../index.js";

test("Can extend the state with a custom annotation", () => {
  const CustomAnnotation = Annotation.Root({
    foo: Annotation<string>,
  });

  type CustomState = CUAState & typeof CustomAnnotation.State;
  type CustomStateUpdate = CUAUpdate & typeof CustomAnnotation.Update;

  const beforeNode = async (
    _state: CustomState
  ): Promise<CustomStateUpdate> => {
    return {};
  };

  const afterNode = async (_state: CustomState): Promise<CustomStateUpdate> => {
    return {};
  };

  // Ensure this does not throw a type error
  const graph = createCua({
    stateModifier: CustomAnnotation,
    nodeBeforeAction: beforeNode,
    nodeAfterAction: afterNode,
  });

  expect(graph).toBeDefined();
});

test("Rejects a remote screenshot instead of downloading it", async () => {
  const graph = createCua({ zdrEnabled: true });
  await expect(
    graph.invoke({
      messages: [
        new ToolMessage({
          content: "https://screenshots.example/screenshot.png",
          tool_call_id: "call-1",
          additional_kwargs: { type: "computer_call_output" },
        }),
      ],
    })
  ).rejects.toThrow("Computer-use screenshots must be inline base64 images.");
});

test("Rejects the deprecated screenshot upload option", () => {
  expect(() => createCua({ uploadScreenshot: async (screenshot) => screenshot }))
    .toThrow("The uploadScreenshot option is no longer supported.");
});
