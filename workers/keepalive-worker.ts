/**
 * Layer-2 Supabase Keep-Alive Cloudflare Worker.
 * Runs every 8 hours (3 real DB reads/day) using ONLY the public anon/publishable key.
 * NEVER configure or use the Supabase service_role key in this worker.
 */

export interface KeepAliveEnv {
  SUPABASE_URL?: string;
  SUPABASE_ANON_KEY?: string;
  RESEND_API_KEY?: string;
  ALERT_EMAIL_TO?: string;
  ALERT_EMAIL_FROM?: string;
}

interface ScheduledControllerLike {
  cron: string;
  scheduledTime: number;
}

interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

interface EndpointCheckResult {
  name: string;
  path: string;
  ok: boolean;
  status: number | null;
  durationMs: number;
  detail: string;
}

const CHECK_TIMEOUT_MS = 8000;
const RESEND_ENDPOINT = "https://api.resend.com/emails";

function createTimeoutSignal(ms: number): { signal: AbortSignal; cleanup: () => void } {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return { signal: AbortSignal.timeout(ms), cleanup: () => undefined };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, cleanup: () => clearTimeout(timer) };
}

function summarizeError(error: unknown): string {
  if (error instanceof Error) {
    return `${error.name}: ${error.message}`.slice(0, 300);
  }
  return String(error).slice(0, 300);
}

async function checkEndpoint(
  name: string,
  baseUrl: string,
  path: string,
  headers: Record<string, string>,
): Promise<EndpointCheckResult> {
  const startedAt = Date.now();
  const { signal, cleanup } = createTimeoutSignal(CHECK_TIMEOUT_MS);
  try {
    const response = await fetch(`${baseUrl}${path}`, {
      method: "GET",
      headers,
      signal,
    });
    const bodyText = await response.text().catch(() => "");
    const durationMs = Date.now() - startedAt;
    if (response.status === 200) {
      return { name, path, ok: true, status: 200, durationMs, detail: "OK" };
    }
    const snippet = bodyText.replace(/\s+/g, " ").trim().slice(0, 240);
    return {
      name,
      path,
      ok: false,
      status: response.status,
      durationMs,
      detail: snippet ? `HTTP ${response.status}: ${snippet}` : `HTTP ${response.status}`,
    };
  } catch (error) {
    return {
      name,
      path,
      ok: false,
      status: null,
      durationMs: Date.now() - startedAt,
      detail: summarizeError(error),
    };
  } finally {
    cleanup();
  }
}

async function sendResendAlert(
  env: KeepAliveEnv,
  subject: string,
  text: string,
): Promise<void> {
  const apiKey = env.RESEND_API_KEY?.trim();
  const from = env.ALERT_EMAIL_FROM?.trim();
  const to = (env.ALERT_EMAIL_TO ?? "")
    .split(",")
    .map((addr) => addr.trim())
    .filter(Boolean);

  if (!apiKey || !from || to.length === 0) {
    console.error("[keepalive] Alert skipped: RESEND_API_KEY, ALERT_EMAIL_FROM, or ALERT_EMAIL_TO not configured.");
    return;
  }

  const { signal, cleanup } = createTimeoutSignal(CHECK_TIMEOUT_MS);
  try {
    const response = await fetch(RESEND_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ from, to, subject, text }),
      signal,
    });
    if (!response.ok) {
      const snippet = (await response.text().catch(() => "")).slice(0, 240);
      console.error(`[keepalive] Resend alert failed with HTTP ${response.status}: ${snippet}`);
    }
  } catch (error) {
    console.error(`[keepalive] Resend alert request failed: ${summarizeError(error)}`);
  } finally {
    cleanup();
  }
}

export async function runKeepAlive(env: KeepAliveEnv, cron = "manual"): Promise<{
  ok: boolean;
  checks: EndpointCheckResult[];
}> {
  const timestamp = new Date().toISOString();
  const rawUrl = env.SUPABASE_URL?.trim();
  const anonKey = env.SUPABASE_ANON_KEY?.trim();

  if (!rawUrl || !anonKey) {
    const detail = "Missing SUPABASE_URL or SUPABASE_ANON_KEY worker configuration.";
    console.error(`[keepalive] ${detail}`);
    await sendResendAlert(
      env,
      "[Trouvaille] Supabase Keep-Alive misconfigured",
      [
        "Trouvaille Supabase Keep-Alive could not run.",
        `Timestamp (UTC): ${timestamp}`,
        `Cron: ${cron}`,
        `Error: ${detail}`,
      ].join("\n"),
    );
    return { ok: false, checks: [] };
  }

  const baseUrl = rawUrl.replace(/\/+$/, "");
  let host = baseUrl;
  try {
    host = new URL(baseUrl).host;
  } catch {
    // Keep raw value if malformed; fetch will report the error.
  }

  const checks = await Promise.all([
    checkEndpoint(
      "PostgREST app_config",
      baseUrl,
      "/rest/v1/app_config?select=key,updated_at&limit=1",
      {
        apikey: anonKey,
        Authorization: `Bearer ${anonKey}`,
        Accept: "application/json",
      },
    ),
    checkEndpoint(
      "GoTrue auth settings",
      baseUrl,
      "/auth/v1/settings",
      {
        apikey: anonKey,
        Accept: "application/json",
      },
    ),
  ]);

  const failures = checks.filter((check) => !check.ok);
  if (failures.length > 0) {
    const summaryLines = checks.map(
      (check) => `- ${check.name} (${check.path}): ${check.ok ? "OK" : "FAILED"} [status=${check.status ?? "NETWORK_ERROR"}, ${check.durationMs}ms] ${check.detail}`,
    );
    console.error(`[keepalive] Supabase health check failed (${host}):\n${summaryLines.join("\n")}`);
    await sendResendAlert(
      env,
      `[Trouvaille] Supabase Keep-Alive FAILED (${failures.map((f) => f.status ?? "ERR").join("/")})`,
      [
        "One or more Supabase keep-alive checks failed for Trouvaille.",
        "",
        `Timestamp (UTC): ${timestamp}`,
        `Cron: ${cron}`,
        `Project Host: ${host}`,
        "",
        "Check Results:",
        ...summaryLines,
        "",
        "Action: Check the Supabase Dashboard to verify the project is active (not paused) and that public.app_config grants SELECT to anon.",
      ].join("\n"),
    );
    return { ok: false, checks };
  }

  console.log(
    `[keepalive] OK (${host}) ${checks.map((c) => `${c.name}=${c.status} (${c.durationMs}ms)`).join(", ")}`,
  );
  return { ok: true, checks };
}

export default {
  async scheduled(
    controller: ScheduledControllerLike,
    env: KeepAliveEnv,
    ctx: ExecutionContextLike,
  ): Promise<void> {
    ctx.waitUntil(runKeepAlive(env, controller.cron));
  },
  async fetch(): Promise<Response> {
    return new Response("Not Found", { status: 404 });
  },
};
