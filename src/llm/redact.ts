/**
 * Redaction for anything that leaves the process: model prompts, PR bodies and
 * log lines. Two layers:
 *   1. Literal secret values from the environment are replaced by name.
 *   2. Common credential shapes (tokens, keys, connection strings) are masked
 *      even when the value did not come from our own env.
 */

const SENSITIVE_ENV_PATTERN =
  /(TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|APIKEY|PRIVATE_KEY|CREDENTIAL|DATABASE_URL|REDIS_URL|_DSN$)/i;

const BUILT_IN_PATTERNS: Array<{ pattern: RegExp; replacement: string }> = [
  { pattern: /postgres(?:ql)?:\/\/\S+/gi, replacement: "postgres://[redacted]" },
  { pattern: /redis:\/\/\S+/gi, replacement: "redis://[redacted]" },
  { pattern: /gh[pousr]_[A-Za-z0-9]{20,}/g, replacement: "[redacted-github-token]" },
  { pattern: /github_pat_[A-Za-z0-9_]{20,}/g, replacement: "[redacted-github-token]" },
  { pattern: /AIza[0-9A-Za-z_-]{20,}/g, replacement: "[redacted-google-key]" },
  { pattern: /sk-[A-Za-z0-9_-]{16,}/g, replacement: "[redacted-api-key]" },
  {
    pattern: /\bbearer\s+[A-Za-z0-9._~+/=-]+/gi,
    replacement: "Bearer [redacted]",
  },
  {
    pattern: /\bauthorization\s*[:=]\s*[^\s"']+/gi,
    replacement: "authorization: [redacted]",
  },
];

/** Secret values from the environment, longest first so substrings do not leak. */
export function collectSecretValues(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  return Object.entries(env)
    .filter(
      ([key, value]) =>
        SENSITIVE_ENV_PATTERN.test(key) && typeof value === "string" && value.length >= 6,
    )
    .map(([, value]) => value as string)
    .sort((a, b) => b.length - a.length);
}

export function redactSecrets(
  text: string,
  secretValues: string[] = collectSecretValues(),
): string {
  let output = text;

  for (const secret of secretValues) {
    if (!secret) continue;
    output = output.split(secret).join("[redacted]");
  }

  for (const { pattern, replacement } of BUILT_IN_PATTERNS) {
    output = output.replace(pattern, replacement);
  }

  return output;
}

/** Defence in depth: refuse to call the model with a prompt that still leaks. */
export function assertPromptIsClean(
  prompt: string,
  secretValues: string[] = collectSecretValues(),
): void {
  const leaked = secretValues.filter((secret) => prompt.includes(secret));
  if (leaked.length > 0) {
    throw new Error(
      `Refusing to send prompt: it contains ${leaked.length} secret value(s) from the environment`,
    );
  }
}
