import { Hono } from "hono";
import { expect, it, vi } from "vitest";
import { cors } from "../src/http/middleware.mjs";

it.each([
  ["the default config", undefined],
  ["a config exposing other headers", { expose_headers: ["x-custom"] }],
])(
  "%s exposes Location, where a thread stream resumes",
  async (_, config) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const app = new Hono().use(cors(config)).get("/", (c) => c.text(""));

    const response = await app.request("/", {
      headers: { Origin: "http://localhost:5173" },
    });
    expect(
      response.headers.get("access-control-expose-headers")?.split(",")
    ).toContain("location");
  }
);
