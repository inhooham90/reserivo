import { z } from 'zod';

/** Compose hands unset variables through as '', which must read as absent. */
const optionalString = z.preprocess((v) => (v === '' ? undefined : v), z.string().min(1).optional());

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3001),
  DATABASE_URL: z.url(),
  /**
   * How to talk TLS to Postgres.
   *   off       — plaintext. Right for the local container, wrong anywhere else.
   *   require   — TLS, certificate verified against the system CA store.
   *   no-verify — TLS, certificate *not* verified.
   *
   * Managed providers (Heroku among them) require TLS but present a
   * certificate their own CA signed, which Node will not trust, so 'no-verify'
   * is the only setting that connects. It protects the traffic from passive
   * eavesdropping but not from an active machine-in-the-middle, which is the
   * accepted trade on those platforms because the hop is inside their network.
   * Never default this on: a silent downgrade is worse than a failed boot.
   */
  DATABASE_SSL: z.enum(['off', 'require', 'no-verify']).default('off'),
  REDIS_URL: z.url().optional(),
  CORS_ORIGIN: z.string().default('http://localhost:3000'),
  /** Email delivery. Unset RESEND_API_KEY → notifications are logged, not sent. */
  // Compose passes an empty string when the variable is unset; treat that as absent.
  RESEND_API_KEY: optionalString,
  /**
   * Marketing email, deliberately on its own key and its own verified
   * subdomain. A salon's campaign that collects spam complaints must not be
   * able to damage the reputation carrying password resets and booking
   * confirmations. Either both unset (campaigns disabled) or both set.
   */
  RESEND_MARKETING_API_KEY: optionalString,
  EMAIL_MARKETING_FROM: optionalString,
  /**
   * SMS delivery. All three must be set before a single text is sent; until
   * then reminders are email-only. Texts go out through the Messaging Service
   * (`MG…`) that holds the approved A2P 10DLC campaign, never from a bare
   * number: Twilio picks the sender from that service's pool, and a number
   * outside it is filtered by carriers (error 30034).
   */
  TWILIO_ACCOUNT_SID: optionalString,
  TWILIO_AUTH_TOKEN: optionalString,
  TWILIO_MESSAGING_SERVICE_SID: optionalString,
  /**
   * Billing. Unset STRIPE_SECRET_KEY → billing is off: nothing is charged and
   * no business is paused (development and tests). Once set, the price and the
   * webhook secret must be too, or a business could subscribe and never be
   * recorded as paid.
   *   STRIPE_PRICE_ID          — the $29/month recurring Price.
   *   STRIPE_INTRO_COUPON_ID   — $28 off, duration "repeating", 3 months. Optional;
   *                              without it the first subscription pays full price.
   *   STRIPE_WEBHOOK_SECRET    — whsec_… of the endpoint pointing at /billing/webhook.
   */
  STRIPE_SECRET_KEY: optionalString,
  STRIPE_PRICE_ID: optionalString,
  STRIPE_INTRO_COUPON_ID: optionalString,
  STRIPE_WEBHOOK_SECRET: optionalString,
  /**
   * Deposits (Stripe Connect). The whsec_… of the *Connect* endpoint pointing at
   * /billing/connect-webhook, a separate endpoint from the one above, with its
   * own secret, that receives events from businesses' connected accounts.
   * Optional: without it deposits still work, because the return from Stripe
   * settles a payment and the settings pane re-reads the account, but refunds
   * made in a business's own Stripe dashboard are not mirrored here.
   */
  STRIPE_CONNECT_WEBHOOK_SECRET: optionalString,
  /**
   * The three plans (packages/shared billing.ts): one recurring monthly Price
   * each, and optionally one intro coupon each (the plan's price less $1,
   * repeating for 3 months). Set all three prices or none. With none, the
   * server keeps selling the single plan behind STRIPE_PRICE_ID, which stays
   * set afterwards so subscriptions bought on it are still recognised.
   */
  STRIPE_PRICE_SOLO: optionalString,
  STRIPE_PRICE_TEAM: optionalString,
  STRIPE_PRICE_STUDIO: optionalString,
  STRIPE_INTRO_COUPON_SOLO: optionalString,
  STRIPE_INTRO_COUPON_TEAM: optionalString,
  STRIPE_INTRO_COUPON_STUDIO: optionalString,
  /**
   * Sales tax through Stripe Tax. Leave unset until Stripe Tax is switched on
   * in the dashboard and the company is registered in each state where it must
   * collect (none yet; see deploy/HEROKU.md → Sales tax): with this on and Stripe Tax off, every
   * checkout fails. 'true' makes checkout collect a billing address and add
   * the tax Stripe calculates.
   */
  STRIPE_AUTOMATIC_TAX: z.preprocess((v) => (v === '' ? undefined : v), z.enum(['true', 'false']).default('false')),
  /**
   * Cloudflare Turnstile, the bot check on online booking. Unset → no check
   * (development and tests). Set it together with the web build's
   * NEXT_PUBLIC_TURNSTILE_SITE_KEY, or every online booking is refused.
   */
  TURNSTILE_SECRET_KEY: optionalString,
  /**
   * Mona, the in-app assistant. Unset ANTHROPIC_API_KEY → she is off and the
   * chat button is not shown (development and tests). MONA_ENABLED=false is
   * the kill switch that turns her off without removing the key.
   * MONA_MONTHLY_CAP_USD is what one business may spend on her per calendar
   * month (UTC); past it she declines until the month turns over.
   */
  ANTHROPIC_API_KEY: optionalString,
  /**
   * PostHog: unhandled errors and server-side product events (signups,
   * bookings, subscriptions). Unset → errors are only logged. Never sent
   * under NODE_ENV=test. The free plan has one project, so dev leaves it unset.
   */
  POSTHOG_KEY: optionalString,
  POSTHOG_HOST: z.preprocess((v) => (v === '' ? undefined : v), z.url().default('https://us.i.posthog.com')),
  MONA_ENABLED: z.preprocess((v) => (v === '' ? undefined : v), z.enum(['true', 'false']).default('true')),
  MONA_MONTHLY_CAP_USD: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().positive().default(20)),
  EMAIL_FROM: z.string().default('Morrri <onboarding@resend.dev>'),
  /**
   * Comma-separated emails that always hold site admin. Applied on boot to
   * accounts that already exist and at registration to new ones. Grant-only:
   * removing an address here never takes the flag away.
   */
  SITE_ADMIN_EMAILS: z.string().default(''),
  /** Public web origin, used to build links we hand to users (invites). */
  WEB_URL: z.url().default('http://localhost:3000'),
  /**
   * Public origin of this API, as a mail client reaches it. Only the campaign
   * List-Unsubscribe header needs it: RFC 8058 one-click is a POST straight
   * from Gmail or Yahoo, which a web page cannot answer.
   */
  PUBLIC_API_URL: z.url().default('http://localhost:3001'),
  JWT_ACCESS_SECRET: z.string().min(16),
  JWT_REFRESH_SECRET: z.string().min(16),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().positive().default(15 * 60),
  REFRESH_TTL_DAYS: z.coerce.number().int().positive().default(30),
}).superRefine((env, ctx) => {
  if (!env.STRIPE_SECRET_KEY) return;
  for (const key of ['STRIPE_PRICE_ID', 'STRIPE_WEBHOOK_SECRET'] as const) {
    if (!env[key]) ctx.addIssue({ code: 'custom', path: [key], message: `required when STRIPE_SECRET_KEY is set` });
  }
  const tiers = ['STRIPE_PRICE_SOLO', 'STRIPE_PRICE_TEAM', 'STRIPE_PRICE_STUDIO'] as const;
  if (tiers.some((key) => env[key])) {
    for (const key of tiers) {
      if (!env[key]) ctx.addIssue({ code: 'custom', path: [key], message: 'set all three plan prices or none' });
    }
  }
});

export type Env = z.infer<typeof envSchema>;

/**
 * Parses SITE_ADMIN_EMAILS. Kept as a raw string in the schema and split here
 * so the value ConfigService hands back is the same shape whether it comes
 * from the validated config or straight from process.env.
 */
export function siteAdminEmails(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
}

/** Used by ConfigModule.forRoot({ validate }) — throws on boot if env is malformed. */
export function validateEnv(config: Record<string, unknown>): Env {
  const result = envSchema.safeParse(config);
  if (!result.success) {
    throw new Error(`Invalid environment:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

/**
 * node-postgres `ssl` option for a DATABASE_SSL setting. Returns false rather
 * than undefined for 'off' so the intent is explicit in the pool config.
 */
export function postgresSsl(mode: Env['DATABASE_SSL']): false | true | { rejectUnauthorized: false } {
  if (mode === 'off') return false;
  return mode === 'require' ? true : { rejectUnauthorized: false };
}
