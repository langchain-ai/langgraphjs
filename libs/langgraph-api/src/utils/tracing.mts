import * as process from "node:process";
import * as langsmith from "langsmith";

export const isTracingEnabled = () => {
  const value =
    process.env?.LANGSMITH_TRACING_V2 ||
    process.env?.LANGCHAIN_TRACING_V2 ||
    process.env?.LANGSMITH_TRACING ||
    process.env?.LANGCHAIN_TRACING;
  return value === "true";
};

/** The agent the env traces into, or null when runs trace to a project. */
export const deploymentAgent = (): {
  id: string;
  environment: string;
} | null => {
  // langsmith before 0.11 has no AgentAddress and ignores LANGSMITH_AGENT_*.
  if (!("AgentAddress" in langsmith)) return null;
  const id = process.env?.LANGSMITH_AGENT_ID;
  const environment = process.env?.LANGSMITH_AGENT_ENVIRONMENT;
  if (!id || !environment) return null;
  // A project as well is invalid: the SDK refuses to trace those runs.
  if (
    process.env?.LANGSMITH_PROJECT ||
    process.env?.LANGCHAIN_PROJECT ||
    process.env?.LANGCHAIN_SESSION
  ) {
    return null;
  }
  try {
    const address = new langsmith.AgentAddress(id, environment);
    return { id: address.id, environment: address.environment };
  } catch {
    return null;
  }
};
