import "dotenv/config";
import { z } from "zod";

/**
 * All configuration is read once, validated, and never logged in full.
 * Anything that looks like a credential is redacted before it reaches a log
 * line, a prompt, or a pull request body.
 */
const configSchema = z.object({
  nodeEnv: z.enum(["development", "test", "production"]).default("development"),
  logLevel: z.string().default("info"),
  apiPort: z.coerce.number().int().positive().default(3000),
  dashboardBaseUrl: z.string().url().default("http://localhost:3000"),
  dashboardUser: z.string().min(1).default("admin"),
  /** Empty disables dashboard login outside production. Required in production. */
  dashboardPassword: z.string().optional(),

  databaseUrl: z.string().min(1),
  redisUrl: z.string().min(1).default("redis://localhost:6379"),

  webhookToken: z.string().min(1).default("change-me"),
  /** Per-service webhook tokens keyed by service slug; they take precedence over the shared token. */
  webhookTokens: z.record(z.string().min(1), z.string().min(1)).default({}),
  logTailPath: z.string().optional(),
  logTailPollMs: z.coerce.number().int().positive().default(1000),

  sandboxImage: z.string().default("node:20-bookworm"),
  sandboxTimeoutMs: z.coerce.number().int().positive().default(240_000),
  sandboxMaxLogLines: z.coerce.number().int().positive().default(400),
  sandboxWorkRoot: z.string().default("/tmp/deploy-doctor/sandboxes"),

  demoTarget: z.object({
    repoUrl: z
      .string()
      .min(1)
      .default("https://github.com/kartikpalan1022-reaper/deploy-doctor-demo.git"),
    branch: z.string().default("main"),
    port: z.coerce.number().int().positive().default(4000),
    healthPath: z.string().default("/health"),
    endpoint: z.string().default("/api/reports/summary"),
  }),

  geminiApiKey: z.string().optional(),
  geminiModel: z.string().default("gemini-3.5-flash-lite"),
  /** Tried in order when the primary model is rate limited or unavailable. */
  geminiFallbackModels: z.array(z.string().min(1)).default([]),

  githubToken: z.string().optional(),
  githubTargetRepo: z
    .string()
    .regex(/^[\w.-]+\/[\w.-]+$/, "expected owner/repo")
    .default("kartikpalan1022-reaper/deploy-doctor-demo"),
  githubBaseBranch: z.string().default("main"),
});

export type Config = z.infer<typeof configSchema>;

/** "a, b" from one env var becomes an array; empty becomes the schema default. */
function parseList(value?: string): string[] | undefined {
  const items = (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return items.length > 0 ? items : undefined;
}

/**
 * "slug=token,slug2=token2" from one env var becomes a map. Bad entries fail
 * loudly and never echo the token value back in the error message.
 */
export function parseServiceTokens(value?: string): Record<string, string> {
  const tokens: Record<string, string> = {};
  const entries = (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  for (const entry of entries) {
    const separator = entry.indexOf("=");
    const service = separator === -1 ? "" : entry.slice(0, separator).trim();
    const token = separator === -1 ? "" : entry.slice(separator + 1).trim();
    if (!service || !token || /\s/.test(service) || /\s/.test(token)) {
      throw new Error(
        "Invalid configuration: every WEBHOOK_TOKENS entry must look like service=token",
      );
    }
    if (service in tokens) {
      throw new Error(
        `Invalid configuration: WEBHOOK_TOKENS lists service "${service}" twice`,
      );
    }
    tokens[service] = token;
  }
  return tokens;
}

let cached: Config | undefined;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  if (cached) return cached;

  const webhookTokens = parseServiceTokens(env.WEBHOOK_TOKENS);

  const parsed = configSchema.safeParse({
    nodeEnv: env.NODE_ENV,
    logLevel: env.LOG_LEVEL,
    apiPort: env.API_PORT,
    dashboardBaseUrl: env.DASHBOARD_BASE_URL,
    dashboardUser: env.DASHBOARD_USER,
    dashboardPassword: env.DASHBOARD_PASSWORD || undefined,
    databaseUrl: env.DATABASE_URL,
    redisUrl: env.REDIS_URL,
    webhookToken: env.WEBHOOK_TOKEN,
    webhookTokens,
    logTailPath: env.LOG_TAIL_PATH || undefined,
    logTailPollMs: env.LOG_TAIL_POLL_MS,
    sandboxImage: env.SANDBOX_IMAGE,
    sandboxTimeoutMs: env.SANDBOX_TIMEOUT_MS,
    sandboxMaxLogLines: env.SANDBOX_MAX_LOG_LINES,
    sandboxWorkRoot: env.SANDBOX_WORK_ROOT,
    demoTarget: {
      repoUrl: env.DEMO_TARGET_REPO_URL,
      branch: env.DEMO_TARGET_BRANCH,
      port: env.DEMO_TARGET_PORT,
      healthPath: env.DEMO_TARGET_HEALTH_PATH,
      endpoint: env.DEMO_TARGET_ENDPOINT,
    },
    geminiApiKey: env.GEMINI_API_KEY || undefined,
    geminiModel: env.GEMINI_MODEL,
    geminiFallbackModels: parseList(env.GEMINI_FALLBACK_MODELS),
    githubToken: env.GITHUB_TOKEN || undefined,
    githubTargetRepo: env.GITHUB_TARGET_REPO,
    githubBaseBranch: env.GITHUB_BASE_BRANCH,
  });

  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid configuration: ${issues}`);
  }

  if (parsed.data.nodeEnv === "production" && !parsed.data.dashboardPassword) {
    throw new Error(
      "Invalid configuration: DASHBOARD_PASSWORD is required when NODE_ENV=production",
    );
  }

  cached = parsed.data;
  return cached;
}

/** Test seam: reset the memoised config. */
export function resetConfig(): void {
  cached = undefined;
}

/** Names of settings that must never be printed or sent to a model. */
export const SECRET_CONFIG_KEYS = [
  "databaseUrl",
  "redisUrl",
  "webhookToken",
  "webhookTokens",
  "dashboardPassword",
  "geminiApiKey",
  "githubToken",
] as const satisfies readonly (keyof Config)[];

export function describeConfig(config: Config): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config)) {
    safe[key] = (SECRET_CONFIG_KEYS as readonly string[]).includes(key)
      ? "[redacted]"
      : value;
  }
  return safe;
}
