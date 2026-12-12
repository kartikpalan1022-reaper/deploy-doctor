import { describe, expect, it } from "vitest";
import { fingerprint, maskDynamicValues, shortFingerprint } from "../src/intake/fingerprint.js";

const base = {
  errorName: "TypeError",
  errorMessage: "Cannot read properties of undefined (reading 'total')",
  stackTrace: [
    "TypeError: Cannot read properties of undefined (reading 'total')",
    "    at getSummary (/app/src/routes/reports.js:24:23)",
    "    at Layer.handle (/app/node_modules/express/lib/router/layer.js:95:5)",
    "    at next (/app/node_modules/express/lib/router/route.js:216:14)",
    "    at /app/src/server.js:41:5",
  ].join("\n"),
};

describe("fingerprint", () => {
  it("returns a stable sha256 hex digest", () => {
    const first = fingerprint(base);
    const second = fingerprint(base);

    expect(first).toBe(second);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
  });

  it("ignores request ids, uuids, timestamps and numbers in the message", () => {
    const first = {
      ...base,
      errorMessage:
        "Cannot read properties of undefined (reading 'total') for request 8f14e45f-ceea-467a-9d0b-5c1c0f2f9a11 at 2026-05-01T10:00:00.000Z after 32 retries",
    };
    const sameBugLater = {
      ...base,
      errorMessage:
        "Cannot read properties of undefined (reading 'total') for request 3b2411aa-1e0b-4f5d-8e45-77c4a92c8e10 at 2026-05-02T18:41:07.500Z after 7 retries",
    };

    expect(fingerprint(first)).toBe(fingerprint(sameBugLater));
  });

  it("keeps a different message distinct from the base error", () => {
    const withExtraContext = {
      ...base,
      errorMessage:
        "Cannot read properties of undefined (reading 'total') for request 8f14e45f-ceea-467a-9d0b-5c1c0f2f9a11",
    };

    expect(fingerprint(withExtraContext)).not.toBe(fingerprint(base));
  });

  it("changes when the failing line changes", () => {
    const moved = {
      ...base,
      stackTrace: base.stackTrace.replace(
        "/app/src/routes/reports.js:24:23",
        "/app/src/routes/reports.js:31:11",
      ),
    };

    expect(fingerprint(moved)).not.toBe(fingerprint(base));
  });

  it("changes when the error type changes", () => {
    expect(fingerprint({ ...base, errorName: "RangeError" })).not.toBe(
      fingerprint(base),
    );
  });

  it("is stable across container root paths", () => {
    const otherRoot = {
      ...base,
      stackTrace: base.stackTrace
        .replace(/\/app\//g, "/usr/src/app/")
        .replace("at getSummary", "at getSummary"),
    };

    expect(fingerprint(otherRoot)).toBe(fingerprint(base));
  });

  it("ignores third-party frames", () => {
    const extraDependencyFrame = {
      ...base,
      stackTrace: base.stackTrace.replace(
        "    at /app/src/server.js:41:5",
        "    at /app/node_modules/pino/lib/tools.js:12:9\n    at /app/src/server.js:41:5",
      ),
    };

    expect(fingerprint(extraDependencyFrame)).toBe(fingerprint(base));
  });

  it("changes when a different repository file frames the error", () => {
    const differentFile = {
      ...base,
      stackTrace: base.stackTrace.replace(
        "/app/src/routes/reports.js:24:23",
        "/app/src/routes/users.js:24:23",
      ),
    };

    expect(fingerprint(differentFile)).not.toBe(fingerprint(base));
  });

  it("shortens the digest for display without changing it", () => {
    const hash = fingerprint(base);
    expect(shortFingerprint(hash)).toHaveLength(12);
    expect(shortFingerprint(hash)).toBe(hash.slice(0, 12));
  });
});

describe("maskDynamicValues", () => {
  it("replaces volatile values but keeps the sentence readable", () => {
    expect(
      maskDynamicValues(
        "Row 42 missing for user 8f14e45f-ceea-467a-9d0b-5c1c0f2f9a11 at 2026-05-01T10:00:00Z",
      ),
    ).toBe("Row N missing for user <uuid> at <timestamp>");
  });

  it("strips ansi colour codes and collapses whitespace", () => {
    expect(maskDynamicValues("\u001b[31mBoom\u001b[0m   now   ")).toBe("Boom now");
  });
});
