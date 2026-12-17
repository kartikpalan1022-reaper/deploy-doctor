import { createHash, timingSafeEqual } from "node:crypto";
import type { Config } from "../config.js";

type WebhookAuthConfig = Pick<Config, "webhookToken" | "webhookTokens">;
type DashboardAuthConfig = Pick<Config, "dashboardUser" | "dashboardPassword">;

/**
 * Constant-time comparison. Hashing first keeps both buffers the same length,
 * so the comparison does not leak the length of the expected secret.
 */
function safeEqual(provided: string, expected: string): boolean {
  const providedDigest = createHash("sha256").update(provided).digest();
  const expectedDigest = createHash("sha256").update(expected).digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

/**
 * A service with its own token only accepts that token. The shared
 * `WEBHOOK_TOKEN` stays as the fallback for services without one.
 */
export function isWebhookAuthorized(
  config: WebhookAuthConfig,
  service: string,
  provided: string | undefined,
): boolean {
  if (!provided) return false;
  const expected = config.webhookTokens[service];
  return safeEqual(provided, expected ?? config.webhookToken);
}

/**
 * HTTP Basic auth for the dashboard and the incidents JSON. With no password
 * set, login is off; `loadConfig` only allows that outside production.
 */
export function isDashboardAuthorized(
  config: DashboardAuthConfig,
  authorization: string | undefined,
): boolean {
  if (!config.dashboardPassword) return true;
  if (!authorization) return false;

  const [scheme, encoded, ...rest] = authorization.split(" ");
  if (rest.length > 0 || scheme?.toLowerCase() !== "basic" || !encoded) {
    return false;
  }

  const decoded = Buffer.from(encoded, "base64").toString("utf8");
  const separator = decoded.indexOf(":");
  if (separator <= 0) return false;

  const user = decoded.slice(0, separator);
  const password = decoded.slice(separator + 1);
  const userMatches = safeEqual(user, config.dashboardUser);
  const passwordMatches = safeEqual(password, config.dashboardPassword);
  return userMatches && passwordMatches;
}
