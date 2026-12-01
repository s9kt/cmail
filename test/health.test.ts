import { describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";

describe("health endpoint", () => {
  it("returns ok: true and service: cmail", async () => {
    const res = await SELF.fetch("http://localhost/api/v1/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, service: "cmail" });
  });
});
