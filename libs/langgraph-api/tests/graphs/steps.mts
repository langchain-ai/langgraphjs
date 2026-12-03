import { AIMessage } from "@langchain/core/messages";
import {
  Annotation,
  type LangGraphRunnableConfig,
  MessagesAnnotation,
  START,
  StateGraph,
} from "@langchain/langgraph";

const State = Annotation.Root({
  ...MessagesAnnotation.spec,
  delay: Annotation<number | undefined>(),
});

const node = async (
  state: typeof State.State,
  config: LangGraphRunnableConfig
) => {
  const step = config.metadata?.langgraph_step as number;
  await new Promise((resolve) => setTimeout(resolve, state.delay ?? 0));
  config.writer?.({ step });
  return {
    messages: [new AIMessage({ id: `step-${step}`, content: `${step}` })],
  };
};

export const graph = new StateGraph(State)
  .addNode("one", node)
  .addNode("two", node)
  .addNode("three", node)
  .addEdge(START, "one")
  .addEdge("one", "two")
  .addEdge("two", "three")
  .compile();
