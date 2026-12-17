import { describe, expect, it } from "vitest";
import { isDashboardAuthorized, isWebhookAuthorized } from "../src/api/auth.js";

function basic(user: string, password: string): string {
  return `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
}

const webhookConfig = {
  webhookToken: "shared-token",
  webhookTokens: {
    "demo-reports-api": "demo-token",
    "payments-api": "payments-token",
  },
};

describe("isWebhookAuthorized", () => {
  it("accepts a service's own token", () => {
    expect(isWebhookAuthorized(webhookConfig, "demo-reports-api", "demo-token")).toBe(true);
  });

  it("rejects another service's token", () => {
    expect(isWebhookAuthorized(webhookConfig, "demo-reports-api", "payments-token")).toBe(false);
  });

  it("rejects the shared token when the service has its own", () => {
    expect(isWebhookAuthorized(webhookConfig, "demo-reports-api", "shared-token")).toBe(false);
  });

  it("falls back to the shared token when the service has none", () => {
    expect(isWebhookAuthorized(webhookConfig, "other-api", "shared-token")).toBe(true);
    expect(isWebhookAuthorized(webhookConfig, "other-api", "demo-token")).toBe(false);
  });

  it("rejects a missing or empty token", () => {
    expect(isWebhookAuthorized(webhookConfig, "demo-reports-api", undefined)).toBe(false);
    expect(isWebhookAuthorized(webhookConfig, "demo-reports-api", "")).toBe(false);
  });
});

describe("isDashboardAuthorized", () => {
  const open = { dashboardUser: "admin", dashboardPassword: undefined };
  const secured = { dashboardUser: "ops", dashboardPassword: "s3cret" };

  it("is open when no password is configured", () => {
    expect(isDashboardAuthorized(open, undefined)).toBe(true);
  });

  it("accepts the configured Basic credentials", () => {
    expect(isDashboardAuthorized(secured, basic("ops", "s3cret"))).toBe(true);
  });

  it("accepts a password that contains a colon", () => {
    const colon = { dashboardUser: "ops", dashboardPassword: "pa:ss" };
    expect(isDashboardAuthorized(colon, basic("ops", "pa:ss"))).toBe(true);
  });

  it("treats the scheme as case-insensitive", () => {
    const header = basic("ops", "s3cret").replace("Basic", "basic");
    expect(isDashboardAuthorized(secured, header)).toBe(true);
  });

  it("rejects missing, malformed, or wrong credentials", () => {
    expect(isDashboardAuthorized(secured, undefined)).toBe(false);
    expect(isDashboardAuthorized(secured, "")).toBe(false);
    expect(isDashboardAuthorized(secured, basic("ops", "wrong"))).toBe(false);
    expect(isDashboardAuthorized(secured, basic("someone", "s3cret"))).toBe(false);
    expect(
      isDashboardAuthorized(
        secured,
        `Bearer ${Buffer.from("ops:s3cret").toString("base64")}`,
      ),
    ).toBe(false);
    expect(
      isDashboardAuthorized(secured, `Basic ${Buffer.from("ops").toString("base64")}`),
    ).toBe(false);
  });
});
