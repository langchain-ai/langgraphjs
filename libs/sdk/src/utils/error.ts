export const isError = (error: unknown): error is Error => {
  // check for presence of `Error.isError` for newer browsers
  if ("isError" in Error && typeof Error.isError === "function") {
    return Error.isError(error);
  }

  // Resort to checking string tag
  const stringTag = Object.prototype.toString.call(error);
  return (
    stringTag === "[object Error]" ||
    stringTag === "[object DOMException]" ||
    stringTag === "[object DOMError]" ||
    stringTag === "[object Exception]"
  );
};

const getCauseError = (error: Error): Error | null => {
  const { cause } = error;
  if (typeof cause !== "object" || cause == null) return null;

  if (!isError(cause)) return null;
  return cause;
};

export const isNetworkError = (error: unknown): error is Error => {
  if (!isError(error)) return false;
  // AsyncCaller replaces a network failure it stopped retrying ("Failed to
  // fetch", "NetworkError ...", "fetch failed") with a ConnectionError, so a
  // reconnect that failed that way is still a network error, not a fatal one.
  if (error.name === "ConnectionError") return true;
  if (error.name !== "TypeError" || typeof error.message !== "string") {
    return false;
  }
  const msg = error.message.toLowerCase();
  const causeMsg = getCauseError(error)?.message?.toLowerCase() ?? "";
  return (
    msg.includes("fetch") ||
    msg.includes("network") ||
    msg.includes("connection") ||
    msg.includes("error sending request") ||
    msg.includes("load failed") ||
    msg.includes("terminated") ||
    causeMsg.includes("other side closed") ||
    causeMsg.includes("socket")
  );
};
