import { describe, expect, it } from "vitest";
import {
  countDiffChanges,
  diffFilePaths,
  DiffParseError,
  extractDiffBlock,
  parseUnifiedDiff,
} from "../src/llm/diff.js";

const twoFileDiff = `diff --git a/src/routes/reports.js b/src/routes/reports.js
index 8a1c2b3..d4e5f60 100644
--- a/src/routes/reports.js
+++ b/src/routes/reports.js
@@ -21,10 +21,12 @@ function getSummary(req, res) {
   const report = reportsService.buildSummary(req.query.month);
-  res.json({ total: report.total.toFixed(2) });
+  if (!report) {
+    return res.status(404).json({ error: "report not found" });
+  }
+  res.json({ total: report.total.toFixed(2) });
 }
 
 module.exports = { getSummary };
diff --git a/src/services/reports.js b/src/services/reports.js
index 1111111..2222222 100644
--- a/src/services/reports.js
+++ b/src/services/reports.js
@@ -1,5 +1,6 @@
 const reports = [];
 
 function buildSummary(month) {
-  return reports.find((report) => report.month === month);
+  const found = reports.find((report) => report.month === month);
+  return found ?? null;
 }
`;

describe("parseUnifiedDiff", () => {
  it("parses every file, path and hunk header", () => {
    const files = parseUnifiedDiff(twoFileDiff);

    expect(files).toHaveLength(2);
    expect(files.map((file) => file.path)).toEqual([
      "src/routes/reports.js",
      "src/services/reports.js",
    ]);
    expect(files[0]?.hunks).toHaveLength(1);
    expect(files[0]?.hunks[0]).toMatchObject({
      oldStart: 21,
      oldLines: 10,
      newStart: 21,
      newLines: 12,
    });
  });

  it("counts additions and deletions", () => {
    const files = parseUnifiedDiff(twoFileDiff);

    expect(files[0]?.additions).toBe(4);
    expect(files[0]?.deletions).toBe(1);
    expect(files[1]?.additions).toBe(2);
    expect(files[1]?.deletions).toBe(1);
    expect(countDiffChanges(files)).toEqual({ additions: 6, deletions: 2 });
  });

  it("lists unique touched paths", () => {
    const files = parseUnifiedDiff(twoFileDiff);
    expect(diffFilePaths(files)).toEqual([
      "src/routes/reports.js",
      "src/services/reports.js",
    ]);
  });

  it("handles new and deleted files", () => {
    const diff = `diff --git a/src/new.js b/src/new.js
new file mode 100644
--- /dev/null
+++ b/src/new.js
@@ -0,0 +1,2 @@
+module.exports = {};
+// created by the agent
diff --git a/src/old.js b/src/old.js
deleted file mode 100644
--- a/src/old.js
+++ /dev/null
@@ -1,1 +0,0 @@
-module.exports = {};
`;
    const files = parseUnifiedDiff(diff);

    expect(files[0]).toMatchObject({ path: "src/new.js", isNew: true });
    expect(files[1]).toMatchObject({ path: "src/old.js", isDeleted: true });
  });

  it("understands quoted paths and diffs without a git header", () => {
    const diff = `--- "a/src/with space.js"
+++ "b/src/with space.js"
@@ -1 +1 @@
-old
+new
`;
    const files = parseUnifiedDiff(diff);

    expect(files).toHaveLength(1);
    expect(files[0]?.path).toBe("src/with space.js");
  });

  it("rejects a diff with no files", () => {
    expect(() => parseUnifiedDiff("just prose, no patch here")).toThrow(
      DiffParseError,
    );
  });

  it("rejects a hunk without a file header", () => {
    expect(() => parseUnifiedDiff("@@ -1 +1 @@\n-a\n+b\n")).toThrow(
      /Hunk found outside of a file section/,
    );
  });

  it("rejects a file entry with no hunk", () => {
    expect(() =>
      parseUnifiedDiff("diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n"),
    ).toThrow(/has no hunks/);
  });

  it("rejects garbage inside a hunk", () => {
    const diff = `--- a/src/a.js
+++ b/src/a.js
@@ -1 +1 @@
-old
+new
what is this line
`;
    expect(() => parseUnifiedDiff(diff)).toThrow(DiffParseError);
  });
});

describe("extractDiffBlock", () => {
  it("strips markdown fences and leading prose", () => {
    const response = `Sure! Here is the patch:

\`\`\`diff
${twoFileDiff}\`\`\`

This fixes the null check.`;

    expect(extractDiffBlock(response)).toBe(twoFileDiff);
  });

  it("accepts a bare diff", () => {
    expect(extractDiffBlock(twoFileDiff)).toBe(twoFileDiff);
  });

  it("keeps a trailing blank context line that is only a space", () => {
    const diff =
      "diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ -2,3 +2,3 @@\n function f() {\n-  old();\n+  new();\n \n";
    expect(extractDiffBlock(diff)).toBe(diff);
  });

  it("throws when the response has no diff at all", () => {
    expect(() => extractDiffBlock("I could not fix this.")).toThrow(
      /no unified diff/,
    );
  });
});
