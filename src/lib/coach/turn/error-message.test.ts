import { describe, expect, it } from "vitest";
import { friendlyTurnError, rawTurnError } from "./error-message";

const apiError = (status: number, message: string) => Object.assign(new Error(message), { status });

describe("what the person reads when a turn fails", () => {
  it("never shows the API's own words", () => {
    for (const e of [
      apiError(400, "messages: final assistant content cannot end with trailing whitespace"),
      apiError(500, "Internal server error"),
      apiError(529, "Overloaded"),
      new Error("ECONNRESET"),
      "weird",
    ]) {
      const msg = friendlyTurnError(e);
      expect(msg).not.toMatch(/Claude API|messages:|ECONNRESET|Overloaded|Internal server/);
      expect(msg.length).toBeGreaterThan(10);
    }
  });

  it("says busy when the model is busy, and drops when the connection drops", () => {
    expect(friendlyTurnError(apiError(529, "Overloaded"))).toMatch(/busy/);
    expect(friendlyTurnError(apiError(429, "rate"))).toMatch(/busy/);
    const timeout = new Error("Request timed out.");
    timeout.name = "APIConnectionTimeoutError";
    expect(friendlyTurnError(timeout)).toMatch(/connection dropped/);
  });

  it("keeps the raw text for the log", () => {
    expect(rawTurnError(apiError(400, "bad"))).toBe("Claude API error (400): bad");
    expect(rawTurnError(new Error("boom"))).toBe("boom");
  });
});

describe("the keep-alive", () => {
  it("is an SSE comment, which readers skip", async () => {
    const { encodeHeartbeat } = await import("./sse");
    const text = new TextDecoder().decode(encodeHeartbeat());
    expect(text.startsWith(":")).toBe(true);
    expect(text.endsWith("\n\n")).toBe(true);
    expect(text).not.toMatch(/^event:|^data:/m);
  });
});
