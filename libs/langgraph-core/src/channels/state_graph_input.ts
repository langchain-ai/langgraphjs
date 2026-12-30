import { EphemeralValue } from "./ephemeral_value.js";

export const STATE_GRAPH_INPUT_KEYS = Symbol.for(
  "langgraph.state_graph_input_keys"
);

/** The START channel keeps the input writer's schema alongside the raw input. */
export class StateGraphInputChannel extends EphemeralValue<unknown> {
  [STATE_GRAPH_INPUT_KEYS]: ReadonlySet<string> | "__root__" | undefined =
    undefined;

  override fromCheckpoint(checkpoint?: unknown): this {
    const empty = new StateGraphInputChannel(this.guard);
    if (checkpoint !== undefined) {
      empty.value = [checkpoint];
    }
    empty[STATE_GRAPH_INPUT_KEYS] = this[STATE_GRAPH_INPUT_KEYS];
    return empty as this;
  }
}
