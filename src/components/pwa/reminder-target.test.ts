import { describe, it, expect } from "vitest";
import { reminderTarget } from "./RegisterServiceWorker";

const here = { origin: "https://www.aims-hq.com", pathname: "/hq", search: "" };

describe("reminderTarget", () => {
  it("goes to the address a tapped reminder names", () => {
    expect(reminderTarget({ type: "aims-open", url: "https://www.aims-hq.com/commitments?open=x&company=y" }, here)).toBe(
      "https://www.aims-hq.com/commitments?open=x&company=y",
    );
  });
  it("stays put when already there, so a page that loads after a tap is not sent round again", () => {
    expect(reminderTarget({ type: "aims-open", url: "https://www.aims-hq.com/hq" }, here)).toBeNull();
  });
  it("ignores another site, another message, and junk", () => {
    expect(reminderTarget({ type: "aims-open", url: "https://evil.test/x" }, here)).toBeNull();
    expect(reminderTarget({ type: "other", url: "/commitments" }, here)).toBeNull();
    expect(reminderTarget(null, here)).toBeNull();
    expect(reminderTarget({ type: "aims-open", url: 5 }, here)).toBeNull();
  });
});
