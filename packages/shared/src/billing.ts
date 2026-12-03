import { z } from 'zod';

/*
 * One subscription per business. Stripe holds the authoritative Price and
 * Coupon; these constants are what the copy promises, so a change in the
 * Stripe dashboard has to be mirrored here or the page says the wrong amount.
 */

/**
 * Three plans, by how many people take appointments (hold the DESIGNER
 * role). Managers who don't take appointments never count. `maxBookable`
 * null means unlimited. `monaCapUsd` is what the business may spend on Mona
 * per month, so her allowance grows with what the business pays.
 */
export const PLAN_IDS = ['SOLO', 'TEAM', 'STUDIO'] as const;
export type PlanId = (typeof PLAN_IDS)[number];
export const planIdSchema = z.enum(PLAN_IDS);

export const PLANS: Record<PlanId, { priceCents: number; maxBookable: number | null; monaCapUsd: number }> = {
  SOLO: { priceCents: 1900, maxBookable: 1, monaCapUsd: 5 },
  TEAM: { priceCents: 3900, maxBookable: 9, monaCapUsd: 20 },
  STUDIO: { priceCents: 7900, maxBookable: null, monaCapUsd: 40 },
};

/**
 * The single $29 plan sold before the tiers (until December 2026). A
 * subscription still on its Stripe price is `LEGACY`: unlimited team, Team's
 * Mona allowance, and moved to a tier after 30 days' notice.
 */
export const LEGACY_PLAN_PRICE_CENTS = 2900;
export type SubscriptionPlan = PlanId | 'LEGACY';
export const subscriptionPlanSchema = z.enum([...PLAN_IDS, 'LEGACY']);

export function planFits(plan: PlanId, bookable: number): boolean {
  const max = PLANS[plan].maxBookable;
  return max === null || bookable <= max;
}

/** The smallest plan that covers a team with this many people taking appointments. */
export function planForTeam(bookable: number): PlanId {
  return PLAN_IDS.find((id) => planFits(id, bookable)) ?? 'STUDIO';
}

export function planPriceCents(plan: SubscriptionPlan): number {
  return plan === 'LEGACY' ? LEGACY_PLAN_PRICE_CENTS : PLANS[plan].priceCents;
}

/**
 * The introductory offer: $1 a month for the first three months, on every
 * plan (one repeating coupon per plan, each the plan's price less $1).
 */
export const INTRO_PRICE_CENTS = 100;
export const INTRO_MONTHS = 3;
/**
 * Whether the public site advertises the intro offer (the promo banner and
 * the pricing page). Turn it off together with removing STRIPE_INTRO_COUPON_ID
 * when the promotion ends, so nothing promises a price checkout won't give.
 */
export const INTRO_OFFER_ADVERTISED = true;

/**
 * Stripe subscription statuses during which the business is paid up enough to
 * take online bookings. `past_due` is included on purpose: Stripe is still
 * retrying the card, and pausing a business on the first decline would punish
 * an expired card harder than a cancellation. When the retries run out Stripe
 * moves it to `canceled` or `unpaid` (per the dashboard's dunning settings).
 */
export const LIVE_SUBSCRIPTION_STATUSES = ['active', 'trialing', 'past_due'] as const;

export function isLiveSubscription(status: string | null | undefined): boolean {
  return (LIVE_SUBSCRIPTION_STATUSES as readonly string[]).includes(status ?? '');
}

/**
 * A site admin's override of how billing treats one business (`Salon.billingOverride`).
 *   FREE  — never charged: online booking always on, checkout refused, no plan limits,
 *           Mona capped at FREE_MONA_CAP_USD. For our own and test businesses.
 *   TRIAL — online booking off until the business subscribes, whatever its grace period
 *           says, and even with billing switched off. Subscribing clears it.
 * Null is the normal path: Stripe decides.
 */
export const billingOverrideSchema = z.enum(['FREE', 'TRIAL']);
export type BillingOverride = z.infer<typeof billingOverrideSchema>;

/** What a FREE business may spend on Mona each month, in USD. */
export const FREE_MONA_CAP_USD = 1;

/**
 * What the billing pane shows.
 *   free     — a site admin made this business free. Bookable, nothing to pay.
 *   trial    — a site admin put it on trial. Online booking paused until it subscribes.
 *   active   — subscribed and paid.
 *   pastDue  — subscribed, last charge failed, Stripe still retrying. Still bookable.
 *   grace    — no subscription yet, inside the rollout grace period. Still bookable.
 *   inactive — had a subscription; it ended. Online booking paused.
 *   none     — never subscribed. Online booking paused.
 */
export const billingStateSchema = z.enum(['free', 'trial', 'active', 'pastDue', 'grace', 'inactive', 'none']);
export type BillingState = z.infer<typeof billingStateSchema>;

export const billingStatusSchema = z.object({
  /**
   * off         — no Stripe keys on this server (development): nothing charged, nothing paused.
   * ready       — payments work.
   * unavailable — keys are set but the Stripe setup is broken (see the API log). Nothing is paused meanwhile.
   */
  setup: z.enum(['off', 'ready', 'unavailable']),
  /** True only when `setup` is ready: a business then needs a subscription (or grace) to take online bookings. */
  enforced: z.boolean(),
  acceptingBookings: z.boolean(),
  state: billingStateSchema,
  graceUntil: z.string().nullable(),
  /** When the current period ends: the next charge, or the last day if cancelling. */
  currentPeriodEnd: z.string().nullable(),
  cancelAtPeriodEnd: z.boolean(),
  /** A Stripe customer exists, so the billing portal can open. */
  hasBillingAccount: z.boolean(),
  /** The first subscription gets the intro discount, or a promo code instead. Later ones pay full price. */
  introOffer: z.boolean(),
  /** False while the server still sells the single legacy plan (the tier prices are not configured). */
  tiers: z.boolean(),
  /** The plan the subscription is on; null when there is none. */
  plan: subscriptionPlanSchema.nullable(),
  /** People who take appointments now, plus invitations out to people who would. */
  bookable: z.number().int(),
  /** The smallest plan that covers that team: what checkout sells, and the least a manager may switch to. */
  requiredPlan: planIdSchema,
});
export type BillingStatus = z.infer<typeof billingStatusSchema>;

export const startCheckoutSchema = z.object({
  /** A Stripe promotion code (e.g. a free six months) used *instead of* the intro discount. */
  promoCode: z
    .string()
    .trim()
    .max(64)
    .transform((v) => v || undefined)
    .optional(),
  /** A bigger plan than the team needs yet. Omit for the smallest that fits; one that doesn't fit is refused. */
  plan: planIdSchema.optional(),
});
export type StartCheckoutInput = z.infer<typeof startCheckoutSchema>;

/** Both checkout and the billing portal answer with a Stripe-hosted URL to send the browser to. */
export const billingRedirectSchema = z.object({ url: z.string() });
export type BillingRedirect = z.infer<typeof billingRedirectSchema>;

export const changePlanSchema = z.object({ plan: planIdSchema });
export type ChangePlanInput = z.infer<typeof changePlanSchema>;

/** The API's refusal when adding someone who takes appointments would outgrow the plan. */
export const PLAN_LIMIT_CODE = 'PLAN_LIMIT';
