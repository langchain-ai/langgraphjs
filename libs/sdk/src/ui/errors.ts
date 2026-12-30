import { toRefusal } from "../stream/refusal.js";

export class StreamError extends Error {
  constructor(data: { error?: string; name?: string; message: string }) {
    super(data.message, { cause: data });
    this.name = data.name ?? data.error ?? "StreamError";
    if (this.name === "UnknownInterruptError") {
      const refusal = toRefusal(data);
      if (refusal) Object.assign(this, refusal);
    }
  }

  static isStructuredError(error: unknown): error is {
    error?: string;
    name?: string;
    message: string;
  } {
    return typeof error === "object" && error != null && "message" in error;
  }
}
