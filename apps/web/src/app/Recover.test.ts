import { describe, expect, it } from "vitest";
import { updated } from "./Recover";

const html = '<script type="module" src="/assets/index-new.js"></script>';

describe("reloading after the site was updated", () => {
  it("reloads when the start page no longer has this page's script", () => {
    expect(updated(html, "/assets/index-old.js", null, 1000)).toBe(true);
  });
  it("does not when it is the same version (a dropped network)", () => {
    expect(updated(html, "/assets/index-new.js", null, 1000)).toBe(false);
    expect(updated(html, "", null, 1000)).toBe(false);
  });
  it("does not twice within a minute", () => {
    expect(updated(html, "/assets/index-old.js", "1000", 60_000)).toBe(false);
    expect(updated(html, "/assets/index-old.js", "1000", 70_000)).toBe(true);
  });
});
