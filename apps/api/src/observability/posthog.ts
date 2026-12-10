import { randomUUID } from 'node:crypto';
import { scrubPersonal } from '@reserivo/shared';

/**
 * PostHog from the API: the product events the browser cannot be trusted to
 * send (an ad blocker drops them, a webhook has no browser) and the errors
 * nobody would otherwise see. Off until POSTHOG_KEY is set, and always off
 * under NODE_ENV=test, because host-side tests read apps/api/.env.
 *
 * A plain module rather than an injected service, like Nest's own Logger:
 * the exception filter and the logger run outside DI, and services that tests
 * construct by hand keep their constructors.
 *
 * Over `fetch`, like Stripe and Twilio, and fire-and-forget: analytics must
 * never slow or fail a request. Nothing personal goes out: people are their
 * user id, never an email, and error text is scrubbed of addresses and
 * numbers.
 */

let config: { key: string; host: string } | null = null;

/** Called once from main.ts. Without a key every call below does nothing. */
export function configurePostHog(key: string | undefined, host: string, nodeEnv: string): void {
  config = key && nodeEnv !== 'test' ? { key, host: host.replace(/\/$/, '') } : null;
}

export function postHogEnabled(): boolean {
  return config !== null;
}

/**
 * A product event. `distinctId` is the user id of whoever did it; null (a
 * guest, a webhook) sends it without creating a person, so guests never
 * become profiles.
 */
export function track(event: string, distinctId: string | null, properties: Record<string, unknown> = {}): void {
  send(event, distinctId, properties);
}

/** Errors per minute we report; a crash loop must not spend the month's free allowance in an hour. */
const ERROR_BUDGET_PER_MINUTE = 30;
let budget = { minute: 0, used: 0 };

/** An error nobody handled: a 500, a failed cron job, an ERROR log line. */
export function reportError(error: unknown, context: { source: string; userId?: string | null; [key: string]: unknown }): void {
  if (!config) return;
  const minute = Math.floor(Date.now() / 60_000);
  if (budget.minute !== minute) budget = { minute, used: 0 };
  if (++budget.used > ERROR_BUDGET_PER_MINUTE) return;

  const err = error instanceof Error ? error : new Error(typeof error === 'string' ? error : safeJson(error));
  const { userId, ...rest } = context;
  send('$exception', userId ?? null, {
    ...rest,
    $exception_list: [
      {
        type: err.name || 'Error',
        value: scrubPersonal(err.message),
        mechanism: { handled: false, synthetic: !(error instanceof Error) },
        stacktrace: { type: 'raw', frames: frames(err.stack) },
      },
    ],
  });
}

function send(event: string, distinctId: string | null, properties: Record<string, unknown>): void {
  if (!config) return;
  const body = {
    api_key: config.key,
    event,
    distinct_id: distinctId ?? randomUUID(),
    timestamp: new Date().toISOString(),
    properties: { ...properties, $lib: 'morrri-api', ...(distinctId ? {} : { $process_person_profile: false }) },
  };
  fetch(`${config.host}/i/v0/e/`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5_000),
  }).catch((e: unknown) => {
    // console, not Logger: an ERROR log is itself reported, which would loop.
    console.warn(`[PostHog] could not send ${event}: ${e instanceof Error ? e.message : String(e)}`);
  });
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** V8 stack lines into PostHog's raw frames, oldest call first. */
function frames(stack: string | undefined) {
  if (!stack) return [];
  const out = [];
  for (const line of stack.split('\n').slice(1)) {
    const m = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(line);
    if (!m) continue;
    const filename = m[2].replace(/^file:\/\//, '');
    out.push({
      platform: 'node:javascript',
      function: m[1] ?? '?',
      filename,
      lineno: Number(m[3]),
      colno: Number(m[4]),
      in_app: !filename.includes('node_modules') && !filename.startsWith('node:'),
    });
  }
  return out.reverse();
}
