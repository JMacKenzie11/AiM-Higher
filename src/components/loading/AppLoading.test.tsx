import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AppLoading } from "./AppLoading";

describe("AppLoading", () => {
  const html = renderToStaticMarkup(<AppLoading />);

  it("shows no text, only the animated logo (Jason, 2026-12-09)", () => {
    expect(html.replace(/<[^>]+>/g, "").trim()).toBe("");
    expect(html.match(/<rect\b/g)).toHaveLength(3);
  });

  it("still tells a screen reader it is loading", () => {
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-label="Loading"');
  });
});
