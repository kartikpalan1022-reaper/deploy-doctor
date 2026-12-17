import { afterEach, describe, expect, it } from "vitest";
import { loadConfig, parseServiceTokens, resetConfig } from "../src/config.js";

const databaseUrl = "postgresql://u:p@localhost:5432/db?schema=public";

afterEach(() => {
  resetConfig();
});

describe("parseServiceTokens", () => {
  it("parses service=token pairs and ignores spaces", () => {
    expect(parseServiceTokens("demo-reports-api=svc-a, payments-api=svc-b")).toEqual({
      "demo-reports-api": "svc-a",
      "payments-api": "svc-b",
    });
  });

  it("keeps '=' characters inside a token", () => {
    expect(parseServiceTokens("svc=abc=def")).toEqual({ svc: "abc=def" });
  });

  it("returns an empty map for an empty value", () => {
    expect(parseServiceTokens()).toEqual({});
    expect(parseServiceTokens("  ")).toEqual({});
  });

  it("rejects a malformed entry and a duplicate service", () => {
    expect(() => parseServiceTokens("svc=")).toThrow(/service=token/);
    expect(() => parseServiceTokens("=tok")).toThrow(/service=token/);
    expect(() => parseServiceTokens("svc=a,svc=b")).toThrow(/twice/);
  });
});

describe("loadConfig auth settings", () => {
  it("loads per-service webhook tokens from WEBHOOK_TOKENS", () => {
    const config = loadConfig({
      DATABASE_URL: databaseUrl,
      WEBHOOK_TOKENS: "demo=one,pay=two",
    });

    expect(config.webhookTokens).toEqual({ demo: "one", pay: "two" });
    expect(config.webhookToken).toBe("change-me");
  });

  it("defaults the dashboard login to off in development", () => {
    const config = loadConfig({ DATABASE_URL: databaseUrl });

    expect(config.dashboardUser).toBe("admin");
    expect(config.dashboardPassword).toBeUndefined();
  });

  it("requires DASHBOARD_PASSWORD in production", () => {
    expect(() =>
      loadConfig({ NODE_ENV: "production", DATABASE_URL: databaseUrl }),
    ).toThrow(/DASHBOARD_PASSWORD/);

    resetConfig();
    const config = loadConfig({
      NODE_ENV: "production",
      DATABASE_URL: databaseUrl,
      DASHBOARD_USER: "ops",
      DASHBOARD_PASSWORD: "s3cret",
    });
    expect(config.dashboardUser).toBe("ops");
    expect(config.dashboardPassword).toBe("s3cret");
  });

  it("throws a clear error for a bad WEBHOOK_TOKENS entry", () => {
    expect(() =>
      loadConfig({ DATABASE_URL: databaseUrl, WEBHOOK_TOKENS: "nope" }),
    ).toThrow(/WEBHOOK_TOKENS/);
  });
});
