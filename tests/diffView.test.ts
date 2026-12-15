import { describe, expect, it } from "vitest";
import { classifyDiffLine, diffRows, renderDiff } from "../src/api/diffView.js";

const patch = `diff --git a/src/routes/reports.js b/src/routes/reports.js
--- a/src/routes/reports.js
+++ b/src/routes/reports.js
@@ -1,3 +1,3 @@
 const express = require("express");
-const total = data.total;
+const total = data?.total ?? 0;
 module.exports = router;
`;

describe("classifyDiffLine", () => {
  it("labels file headers, hunks, additions, deletions and context", () => {
    expect(classifyDiffLine("diff --git a/x b/x")).toBe("file");
    expect(classifyDiffLine("--- a/x")).toBe("file");
    expect(classifyDiffLine("+++ b/x")).toBe("file");
    expect(classifyDiffLine("@@ -1,3 +1,3 @@")).toBe("hunk");
    expect(classifyDiffLine("+const total = 0;")).toBe("add");
    expect(classifyDiffLine("-const total = data.total;")).toBe("del");
    expect(classifyDiffLine(" module.exports = router;")).toBe("context");
    expect(classifyDiffLine("\\ No newline at end of file")).toBe("meta");
  });
});

describe("diffRows", () => {
  it("keeps one row per line in order", () => {
    const rows = diffRows(patch);
    // The fixture ends with a newline, which gives one empty context row.
    expect(rows).toHaveLength(9);
    expect(rows[8]).toEqual({ kind: "context", text: "" });
    expect(rows.filter((row) => row.kind === "add")).toHaveLength(1);
    expect(rows.filter((row) => row.kind === "del")).toHaveLength(1);
  });
});

describe("renderDiff", () => {
  it("renders added and removed lines with their own class", () => {
    const html = renderDiff(patch);
    expect(html).toContain('<span class="diff-line diff-add">+const total = data?.total ?? 0;</span>');
    expect(html).toContain('<span class="diff-line diff-del">-const total = data.total;</span>');
    expect(html).toContain('<span class="diff-line diff-hunk">@@ -1,3 +1,3 @@</span>');
  });

  it("escapes HTML inside the diff", () => {
    const html = renderDiff("+const x = \"<script>alert(1)</script>\";");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("says so when there is no patch", () => {
    expect(renderDiff(null)).toContain("No patch was proposed.");
    expect(renderDiff("   ")).toContain("No patch was proposed.");
  });
});
