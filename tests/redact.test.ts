import { describe, expect, it } from "vitest";
import {
  assertPromptIsClean,
  collectSecretValues,
  redactSecrets,
} from "../src/llm/redact.js";

describe("redactSecrets", () => {
  it("removes literal values from the environment", () => {
    const env = { GEMINI_API_KEY: "AIzaSyFakeKeyValue1234567890", LOG_LEVEL: "info" };
    const secrets = collectSecretValues(env);

    expect(secrets).toEqual(["AIzaSyFakeKeyValue1234567890"]);
    expect(
      redactSecrets("using AIzaSyFakeKeyValue1234567890 now", secrets),
    ).toBe("using [redacted] now");
  });

  it("masks credential shapes even without env values", () => {
    // Built at runtime so the repository contains no realistic-looking token.
    const fakeToken = ["gh", "p_", "abcdefghijklmnopqrstuvwxyz0123456789"].join("");
    const text = [
      "DATABASE_URL=postgresql://user:pass@db:5432/app",
      `token ${fakeToken}`,
      "Authorization: Bearer abc.def.ghi",
    ].join("\n");

    const redacted = redactSecrets(text, []);

    expect(redacted).not.toContain("user:pass");
    expect(redacted).not.toContain(fakeToken);
    expect(redacted).not.toContain("abc.def.ghi");
  });

  it("ignores short or non-sensitive env entries", () => {
    expect(collectSecretValues({ API_KEY: "abc", PORT: "3000" })).toEqual([]);
  });
});

describe("assertPromptIsClean", () => {
  it("throws when a secret value is still present", () => {
    expect(() =>
      assertPromptIsClean("key=super-secret-value", ["super-secret-value"]),
    ).toThrow(/Refusing to send prompt/);
  });

  it("passes for a clean prompt", () => {
    expect(() =>
      assertPromptIsClean("fix this error", ["super-secret-value"]),
    ).not.toThrow();
  });
});
