import { describe, expect, it } from "vitest";
import { renderSandboxLog, tailLog } from "../src/api/logView.js";

describe("tailLog", () => {
  it("keeps the end of a long log and counts the rest", () => {
    const log = Array.from({ length: 10 }, (_, index) => `line ${index + 1}`).join("\n");
    const tail = tailLog(log, 3);

    expect(tail.truncated).toBe(true);
    expect(tail.totalLines).toBe(10);
    expect(tail.shownLines).toBe(3);
    expect(tail.text).toBe("line 8\nline 9\nline 10");
  });

  it("does not count a trailing newline as a line", () => {
    const tail = tailLog("one\ntwo\n", 10);

    expect(tail.truncated).toBe(false);
    expect(tail.totalLines).toBe(2);
    expect(tail.text).toBe("one\ntwo");
  });

  it("handles a missing log", () => {
    expect(tailLog(null)).toEqual({
      text: "",
      shownLines: 0,
      totalLines: 0,
      truncated: false,
    });
  });
});

describe("renderSandboxLog", () => {
  it("notes when the log was shortened", () => {
    const log = Array.from({ length: 5 }, (_, index) => `line ${index + 1}`).join("\n");
    const html = renderSandboxLog(log, 2);

    expect(html).toContain("Showing the last 2 of 5 lines.");
    expect(html).toContain("line 4\nline 5");
    expect(html).not.toContain("line 3");
  });

  it("escapes HTML in the log", () => {
    const html = renderSandboxLog("Error: <img src=x onerror=alert(1)>");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

  it("says so when there is no log", () => {
    expect(renderSandboxLog(null)).toContain("No sandbox log was captured.");
  });
});
