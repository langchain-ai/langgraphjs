import { afterEach, describe, expect, it, vi } from "vitest";
import {
  resolveApiVersion,
  resolveConfigApiVersion,
} from "../src/utils/api-version.mjs";
import { getConfig } from "../src/utils/config.mjs";
import { getBaseImage } from "../src/docker/docker.mjs";

const published = [{ yanked: false }];
const releases = {
  "0.18.0.dev5": published,
  "0.18.0.dev6": published,
  "0.18.0rc2": published,
  "0.18.0rc10": published,
  "0.18.7": published,
  "0.18.9": [{ yanked: true }],
  "0.18.10": [],
  "0.18.11\n": published,
  "0.19.0": published,
  "0.20.0rc1": published,
  "1.0.0rc1": published,
};

function mockPyPI(versions: Record<string, unknown> = releases) {
  const fetchMock = vi.fn().mockResolvedValue(Response.json({ releases: versions }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe("api_version ranges", () => {
  it.each([
    ["~=0.18.0.dev5", "0.18.7"],
    [">~=0.18.0.dev5", "0.19.0"],
    ["~=0.18", "0.20.0rc1"],
  ])("resolves %s to %s", async (range, expected) => {
    const fetchMock = mockPyPI();
    await expect(resolveApiVersion(range)).resolves.toBe(expected);
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      "https://pypi.org/pypi/langgraph-api/json",
      { signal: expect.any(AbortSignal) }
    );
  });

  it("keeps a dev floor until an RC is published and orders RCs numerically", async () => {
    mockPyPI({ "0.18.0.dev5": published, "0.18.0.dev6": published });
    await expect(resolveApiVersion("~=0.18.0.dev5")).resolves.toBe("0.18.0.dev5");
    mockPyPI({ "0.18.0rc10": published, "0.18.0rc2": published });
    await expect(resolveApiVersion("~=0.18.0.dev5")).resolves.toBe("0.18.0rc10");
  });

  it("resolves a config range to a versioned Node image without mutating the input", async () => {
    mockPyPI();
    const config = getConfig({
      api_version: "~=0.18.0",
      graphs: { agent: "./agent.js:graph" },
      node_version: "22",
    });
    const resolved = await resolveConfigApiVersion(config);
    expect(getBaseImage(resolved)).toBe("langchain/langgraphjs-api:0.18.7-node22");
    expect(config.api_version).toBe("~=0.18.0");
  });

  it("leaves pins alone and rejects malformed ranges before fetching", async () => {
    const fetchMock = mockPyPI();
    for (const pin of [undefined, "0.18", "0.18.7", "0.18.0rc2"]) {
      await expect(resolveApiVersion(pin)).resolves.toBe(pin);
    }
    await expect(resolveApiVersion(">=~0.18.0")).rejects.toThrow("Invalid api_version range");
    expect(() => getConfig({ api_version: "~=0.18.0-beta", graphs: {} })).toThrow("version range");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("offers an exact pin when no published release matches or PyPI is unavailable", async () => {
    const fetchMock = mockPyPI();
    await expect(resolveApiVersion("~=0.17.0")).rejects.toThrow("No published langgraph-api releases match");
    fetchMock.mockRejectedValueOnce(new Error("network unavailable"));
    await expect(resolveApiVersion("~=0.18.0")).rejects.toThrow("Pin an exact version to build offline");
  });
});
