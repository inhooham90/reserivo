import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  FREE_MONA_CAP_USD,
  isLiveSubscription,
  LEGACY_PLAN_PRICE_CENTS,
  PLAN_IDS,
  PLAN_LIMIT_CODE,
  planFits,
  planForTeam,
  planPriceCents,
  PLANS,
  type BillingRedirect,
  type BillingStatus,
  type PlanId,
  type StartCheckoutInput,
  type SubscriptionPlan,
} from '@reserivo/shared';
import type { Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { acceptsOnlineBookings, billingState, type SalonBillingFields } from './billing-state.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { discountEnd, StripeClient, StripeRequestError, type StripeEvent, type StripeSubscription } from './stripe.client.js';
import { verifyStripeSignature } from './stripe-signature.js';
import { track } from '../observability/posthog.js';

/** How long before a discounted price ends the business is told. */
const PRICE_NOTICE_DAYS = 7;
/** Notice a business on the old single plan gets before it moves to a tier; Terms section 8 promises it. */
const PLAN_MIGRATION_NOTICE_DAYS = 30;
const PLAN_NAMES: Record<PlanId, string> = { SOLO: 'Solo', TEAM: 'Team', STUDIO: 'Studio' };
const PRICE_ENV = { SOLO: 'STRIPE_PRICE_SOLO', TEAM: 'STRIPE_PRICE_TEAM', STUDIO: 'STRIPE_PRICE_STUDIO' } as const;
const COUPON_ENV = { SOLO: 'STRIPE_INTRO_COUPON_SOLO', TEAM: 'STRIPE_INTRO_COUPON_TEAM', STUDIO: 'STRIPE_INTRO_COUPON_STUDIO' } as const;

/** Every event that can change a subscription. Each one re-reads it from Stripe, so arrival order does not matter. */
const SUBSCRIPTION_EVENTS = new Set([
  'checkout.session.completed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'customer.subscription.paused',
  'customer.subscription.resumed',
]);

/**
 * One $29/month Stripe subscription per business. Stripe owns the money and
 * the truth; the Salon row mirrors the subscription, written only by the
 * webhook, so the public booking page can decide without a network call.
 *
 * The first subscription gets a discount: either the intro coupon ($1/month
 * for three months) applied automatically, or — when the manager types one — a
 * promotion code in its place. Stripe Checkout cannot both pre-apply a
 * discount and show its own code box, so the code is entered on our page and
 * looked up here.
 */
@Injectable()
export class BillingService implements OnApplicationBootstrap {
  private readonly logger = new Logger(BillingService.name);
  /**
   * Why payments cannot work right now, or null when they can. Set by
   * `checkSetup`, which runs at boot and again (at most once a minute) while
   * there is a problem, so fixing it in Stripe needs no restart.
   */
  private problem: string | null = null;
  private checkedAt = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: StripeClient,
    private readonly config: ConfigService<Env, true>,
    private readonly notifications: NotificationsService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.checkSetup();
  }

  get configured(): boolean {
    return Boolean(this.config.get('STRIPE_SECRET_KEY'));
  }

  /**
   * Whether a business needs a live subscription (or grace) to take online
   * bookings. False without Stripe keys, and false while the setup is broken:
   * if nobody can pay, pausing everybody would punish businesses for our
   * mistake, so a misconfiguration fails open and logs loudly instead.
   */
  get enforced(): boolean {
    return this.configured && this.problem === null;
  }

  /**
   * Confirms the configured price and coupon exist for this key. The usual
   * failure is a live key with test-mode IDs (or the reverse): Stripe keeps
   * the two modes apart, so every checkout would fail with "No such price".
   */
  async checkSetup(now = Date.now()): Promise<string | null> {
    if (!this.configured) return (this.problem = null);
    this.checkedAt = now;
    const key = this.config.get('STRIPE_SECRET_KEY');
    const mode = key.startsWith('sk_live_') || key.startsWith('rk_live_') ? 'live' : 'test';
    const missing = (what: string, id: string) =>
      `${what} ${id} does not exist for this ${mode}-mode key. Test-mode and live-mode objects are separate: create it in ${mode} mode or use the matching key.`;
    try {
      const priceId = this.config.get('STRIPE_PRICE_ID');
      const price = await this.stripe.getPrice(priceId).catch((err) => {
        if (err instanceof StripeRequestError && err.status === 404) throw new Error(missing('STRIPE_PRICE_ID', priceId));
        throw err;
      });
      if (!price.active) throw new Error(`STRIPE_PRICE_ID ${priceId} is archived in Stripe.`);
      const offPrice = (p: typeof price, cents: number) =>
        p.unit_amount !== cents || p.currency !== 'usd' || p.recurring?.interval !== 'month' || p.recurring.interval_count !== 1;
      if (offPrice(price, LEGACY_PLAN_PRICE_CENTS)) {
        // The page would promise one amount while Stripe charges another. Worth shouting about, not worth blocking payments.
        this.logger.warn(`STRIPE_PRICE_ID ${priceId} is not $${LEGACY_PLAN_PRICE_CENTS / 100}/month USD.`);
      }
      if (this.tiersOn) {
        for (const plan of PLAN_IDS) {
          const id = this.config.get(PRICE_ENV[plan])!;
          const tier = await this.stripe.getPrice(id).catch((err) => {
            if (err instanceof StripeRequestError && err.status === 404) throw new Error(missing(PRICE_ENV[plan], id));
            throw err;
          });
          if (!tier.active) throw new Error(`${PRICE_ENV[plan]} ${id} is archived in Stripe.`);
          if (offPrice(tier, PLANS[plan].priceCents)) {
            this.logger.warn(`${PRICE_ENV[plan]} ${id} is not $${PLANS[plan].priceCents / 100}/month USD; update PLANS in packages/shared/src/billing.ts or the price.`);
          }
          const tierCoupon = this.config.get(COUPON_ENV[plan]);
          if (tierCoupon) {
            const c = await this.stripe.getCoupon(tierCoupon).catch((err) => {
              if (err instanceof StripeRequestError && err.status === 404) throw new Error(missing(COUPON_ENV[plan], tierCoupon));
              throw err;
            });
            if (!c.valid) throw new Error(`${COUPON_ENV[plan]} ${tierCoupon} is no longer valid (expired or fully redeemed).`);
          }
        }
      }
      const couponId = this.config.get('STRIPE_INTRO_COUPON_ID');
      if (couponId) {
        const coupon = await this.stripe.getCoupon(couponId).catch((err) => {
          if (err instanceof StripeRequestError && err.status === 404) throw new Error(missing('STRIPE_INTRO_COUPON_ID', couponId));
          throw err;
        });
        if (!coupon.valid) throw new Error(`STRIPE_INTRO_COUPON_ID ${couponId} is no longer valid (expired or fully redeemed).`);
      }
      if (this.problem) this.logger.log('Stripe setup is fine again; online booking enforcement is back on.');
      this.problem = null;
    } catch (err) {
      this.problem =
        err instanceof StripeRequestError
          ? `Stripe refused the setup check: ${err.message}`
          : err instanceof Error && err.message
            ? err.message
            : `Stripe could not be reached (${String(err)}).`;
      this.logger.error(`Billing is unavailable: ${this.problem} Online booking is not being paused for anyone until this is fixed.`);
    }
    return this.problem;
  }

  /** Re-checks a broken setup at most once a minute, so a fix in Stripe or a transient outage recovers on its own. */
  private async recheckIfStale(now = Date.now()) {
    if (this.problem && now - this.checkedAt > 60_000) await this.checkSetup(now);
  }

  /**
   * Whether the three plans are sold. Until their Stripe prices are
   * configured the server keeps selling the single legacy plan exactly as
   * before, so this code can ship ahead of the Stripe setup.
   */
  get tiersOn(): boolean {
    return PLAN_IDS.every((plan) => Boolean(this.config.get(PRICE_ENV[plan])));
  }

  private planOfPrice(priceId: string | undefined): SubscriptionPlan | null {
    if (!priceId) return null;
    if (priceId === this.config.get('STRIPE_PRICE_ID')) return 'LEGACY';
    return PLAN_IDS.find((plan) => this.config.get(PRICE_ENV[plan]) === priceId) ?? null;
  }

  /**
   * People who take appointments at a business, plus invitations still out to
   * people who would. Invitations count so a plan cannot be outgrown by
   * sending ten of them and having them accepted later.
   */
  async bookableCount(salonId: string, now = new Date()): Promise<number> {
    const [members, invited] = await Promise.all([
      this.prisma.salonMembership.count({ where: { salonId, status: 'ACTIVE', roles: { has: 'DESIGNER' } } }),
      this.prisma.invitation.count({
        where: { salonId, roles: { has: 'DESIGNER' }, acceptedAt: null, revokedAt: null, expiresAt: { gt: now } },
      }),
    ]);
    return members + invited;
  }

  /**
   * Refuses adding people who take appointments beyond what the business's
   * plan covers, so the price never rises without a manager choosing the
   * bigger plan first. No limit applies without tiers, without billing, or
   * before a business subscribes (checkout then sells the plan that fits).
   * `alreadyCounted`: the person holds an invitation that is in the count.
   */
  async assertRoomForBookable(salonId: string, adding = 1, alreadyCounted = 0): Promise<void> {
    if (!this.enforced || !this.tiersOn) return;
    const salon = await this.salon(salonId);
    if (salon.billingOverride === 'FREE') return;
    const plan = salon.subscriptionPlan as SubscriptionPlan | null;
    if (!isLiveSubscription(salon.subscriptionStatus) || !plan || plan === 'LEGACY') return;
    const max = PLANS[plan].maxBookable;
    if (max === null) return;
    const after = (await this.bookableCount(salonId)) - alreadyCounted + adding;
    if (after <= max) return;
    const needed = planForTeam(after);
    throw new ConflictException({
      code: PLAN_LIMIT_CODE,
      requiredPlan: needed,
      message: `The ${PLAN_NAMES[plan]} plan covers ${max === 1 ? '1 person' : `up to ${max} people`} taking appointments. Switch to ${PLAN_NAMES[needed]} ($${PLANS[needed].priceCents / 100}/month) in Settings → Billing first.`,
    });
  }

  /**
   * What a business may spend on Mona this month: FREE_MONA_CAP_USD on a free
   * account (always, so testing her costs little), otherwise its plan's
   * allowance, or the server default while plans aren't enforced. `free` lets
   * the limit message say why it is so low.
   */
  async monaAllowance(salonId: string): Promise<{ usd: number; free: boolean }> {
    const salon = await this.salon(salonId);
    if (salon.billingOverride === 'FREE') return { usd: FREE_MONA_CAP_USD, free: true };
    return { usd: this.planMonaCap(salon), free: false };
  }

  private planMonaCap(salon: { subscriptionStatus: string | null; subscriptionPlan: string | null }): number {
    if (!this.enforced || !this.tiersOn) return this.config.get('MONA_MONTHLY_CAP_USD');
    const plan = isLiveSubscription(salon.subscriptionStatus) ? (salon.subscriptionPlan as SubscriptionPlan | null) : null;
    // Not subscribed: the smallest allowance. The old plan: what it always had.
    return PLANS[plan === 'LEGACY' ? 'TEAM' : (plan ?? 'SOLO')].monaCapUsd;
  }

  acceptsBookings(salon: SalonBillingFields, now = new Date()): boolean {
    return acceptsOnlineBookings(salon, now, this.enforced);
  }

  async status(salonId: string, now = new Date()): Promise<BillingStatus> {
    await this.recheckIfStale(now.getTime());
    const salon = await this.salon(salonId);
    const bookable = await this.bookableCount(salonId, now);
    return {
      setup: !this.configured ? 'off' : this.problem ? 'unavailable' : 'ready',
      enforced: this.enforced,
      acceptingBookings: this.acceptsBookings(salon, now),
      state: billingState(salon, now),
      graceUntil: salon.billingGraceUntil?.toISOString() ?? null,
      currentPeriodEnd: salon.subscriptionPeriodEnd?.toISOString() ?? null,
      cancelAtPeriodEnd: salon.subscriptionCancelAtPeriodEnd,
      hasBillingAccount: Boolean(salon.stripeCustomerId),
      introOffer:
        !salon.introOfferUsedAt && Boolean(this.config.get(this.tiersOn ? COUPON_ENV[planForTeam(bookable)] : 'STRIPE_INTRO_COUPON_ID')),
      tiers: this.tiersOn,
      plan: isLiveSubscription(salon.subscriptionStatus) ? ((salon.subscriptionPlan as SubscriptionPlan | null) ?? 'LEGACY') : null,
      bookable,
      requiredPlan: planForTeam(bookable),
    };
  }

  async startCheckout(salonId: string, input: StartCheckoutInput, manager: { email: string }): Promise<BillingRedirect> {
    await this.assertEnabled();
    const salon = await this.salon(salonId);
    if (salon.billingOverride === 'FREE') throw new ConflictException('This business is on a free account; there’s nothing to pay.');
    if (isLiveSubscription(salon.subscriptionStatus)) {
      throw new ConflictException('This business already has a subscription. Manage it from Billing.');
    }

    // With tiers, the team's size decides the plan; a manager may take a bigger one, never a smaller.
    let plan: PlanId | null = null;
    if (this.tiersOn) {
      const bookable = await this.bookableCount(salonId);
      plan = input.plan ?? planForTeam(bookable);
      if (!planFits(plan, bookable)) {
        throw new BadRequestException(`${PLAN_NAMES[plan]} doesn’t cover ${bookable} people taking appointments. Choose ${PLAN_NAMES[planForTeam(bookable)]}.`);
      }
    }
    const priceId = plan ? this.config.get(PRICE_ENV[plan])! : this.config.get('STRIPE_PRICE_ID');
    const introCoupon = this.config.get(plan ? COUPON_ENV[plan] : 'STRIPE_INTRO_COUPON_ID');

    const firstSubscription = !salon.introOfferUsedAt;
    let discount: Record<string, string> = {};
    if (input.promoCode) {
      if (!firstSubscription) throw new BadRequestException('Promo codes apply to a business’s first subscription only');
      const promotionCode = await this.stripe.findPromotionCode(input.promoCode);
      if (!promotionCode) throw new BadRequestException('That promo code isn’t valid');
      discount = { 'discounts[0][promotion_code]': promotionCode };
    } else if (firstSubscription && introCoupon) {
      discount = { 'discounts[0][coupon]': introCoupon };
    }

    const back = `${this.config.get('WEB_URL')}/s/${salonId}/settings/billing`;
    try {
      const session = await this.stripe.createCheckoutSession({
        mode: 'subscription',
        'line_items[0][price]': priceId,
        'line_items[0][quantity]': '1',
        ...discount,
        // Reuse the business's Stripe customer on a re-subscribe, so its invoices stay in one place.
        ...(salon.stripeCustomerId ? { customer: salon.stripeCustomerId } : { customer_email: manager.email }),
        client_reference_id: salonId,
        // The webhook finds the business through this, on every later event too.
        'subscription_data[metadata][salonId]': salonId,
        'metadata[salonId]': salonId,
        // Sales tax, once Stripe Tax is set up (STRIPE_AUTOMATIC_TAX): Stripe needs the
        // billing address to work out the rate, and may save it on a returning customer.
        ...(this.config.get('STRIPE_AUTOMATIC_TAX') === 'true'
          ? {
              'automatic_tax[enabled]': 'true',
              billing_address_collection: 'required',
              ...(salon.stripeCustomerId ? { 'customer_update[address]': 'auto' } : {}),
            }
          : {}),
        // A free promo still collects a card (Stripe's default), so month seven bills without a second sign-up.
        success_url: `${back}?checkout=done`,
        cancel_url: back,
        locale: 'auto',
      });
      return { url: session.url };
    } catch (err) {
      if (err instanceof StripeRequestError) {
        // Our configuration (price, coupon) or Stripe's restrictions on the code; logged by the client.
        if (input.promoCode) throw new BadRequestException(err.message);
        throw new BadGatewayException('Checkout could not be started. Please try again or contact support.');
      }
      throw err;
    }
  }

  /**
   * Moves a live subscription to another plan, on a manager's explicit
   * request. The difference for the rest of the month is charged or credited
   * on the next invoice. A plan too small for the team is refused.
   */
  async changePlan(salonId: string, plan: PlanId): Promise<BillingStatus> {
    await this.assertEnabled();
    if (!this.tiersOn) throw new ConflictException('Plans aren’t available yet');
    const salon = await this.salon(salonId);
    if (!isLiveSubscription(salon.subscriptionStatus) || !salon.stripeSubscriptionId) {
      throw new ConflictException('Subscribe first; the plan is chosen at checkout.');
    }
    if (salon.subscriptionPlan === plan) return this.status(salonId);
    const bookable = await this.bookableCount(salonId);
    if (!planFits(plan, bookable)) {
      throw new BadRequestException(`${PLAN_NAMES[plan]} doesn’t cover ${bookable} people taking appointments.`);
    }
    await this.movePrice(salon.stripeSubscriptionId, plan, true);
    return this.status(salonId);
  }

  private async movePrice(subscriptionId: string, plan: PlanId, prorate: boolean): Promise<void> {
    try {
      const sub = await this.stripe.getSubscription(subscriptionId);
      const itemId = sub.items?.data?.[0]?.id;
      if (!itemId) throw new BadGatewayException('The subscription could not be read. Please try again.');
      await this.stripe.changePrice(subscriptionId, itemId, this.config.get(PRICE_ENV[plan])!, prorate);
      // The webhook will say the same; syncing now means the page is right when it reloads.
      await this.syncSubscription(await this.stripe.getSubscription(subscriptionId));
    } catch (err) {
      if (err instanceof StripeRequestError) throw new BadGatewayException('The plan could not be changed. Please try again or contact support.');
      throw err;
    }
  }

  /** Stripe's hosted portal: change card, see invoices, cancel. */
  async openPortal(salonId: string): Promise<BillingRedirect> {
    await this.assertEnabled();
    const salon = await this.salon(salonId);
    if (!salon.stripeCustomerId) throw new ConflictException('This business has no billing account yet');
    try {
      return await this.stripe.createPortalSession(
        salon.stripeCustomerId,
        `${this.config.get('WEB_URL')}/s/${salonId}/settings/billing`,
      );
    } catch (err) {
      if (err instanceof StripeRequestError) throw new BadGatewayException('Billing could not be opened. Please try again or contact support.');
      throw err;
    }
  }

  async handleWebhook(rawBody: Buffer | undefined, signature: string | undefined): Promise<void> {
    const secret = this.config.get('STRIPE_WEBHOOK_SECRET');
    if (!secret || !rawBody) throw new ServiceUnavailableException();
    if (!verifyStripeSignature(rawBody, signature, secret, Math.floor(Date.now() / 1000))) {
      throw new UnauthorizedException('Bad signature');
    }

    const event = JSON.parse(rawBody.toString('utf8')) as StripeEvent;
    if (!SUBSCRIPTION_EVENTS.has(event.type)) return;
    const obj = event.data.object;
    const subscriptionId =
      obj.object === 'subscription' ? obj.id : typeof obj.subscription === 'string' ? obj.subscription : obj.subscription?.id;
    if (!subscriptionId) return;
    // Re-read rather than trust the payload: events arrive out of order, and the
    // subscription as it is now is the only state worth writing.
    await this.syncSubscription(await this.stripe.getSubscription(subscriptionId));
  }

  async syncSubscription(sub: StripeSubscription, now = new Date()): Promise<void> {
    const salonId = sub.metadata?.salonId;
    const salon = salonId
      ? await this.prisma.salon.findUnique({ where: { id: salonId } })
      : await this.prisma.salon.findUnique({ where: { stripeSubscriptionId: sub.id } });
    if (!salon) {
      this.logger.warn(`subscription ${sub.id} matches no business; ignored`);
      return;
    }
    // Two checkouts opened in two tabs can both complete. The live one wins;
    // a dead subscription never overwrites a live one.
    if (salon.stripeSubscriptionId && salon.stripeSubscriptionId !== sub.id && isLiveSubscription(salon.subscriptionStatus) && !isLiveSubscription(sub.status)) {
      return;
    }

    const periodEnd = sub.items?.data?.[0]?.current_period_end ?? sub.current_period_end;
    const discountEndsAt = discountEnd(sub);
    await this.prisma.salon.update({
      where: { id: salon.id },
      data: {
        subscriptionPlan: this.planOfPrice(sub.items?.data?.[0]?.price?.id) ?? salon.subscriptionPlan,
        discountEndsAt,
        // A different end date is a different price change, owed its own notice.
        ...(discountEndsAt?.getTime() !== salon.discountEndsAt?.getTime() ? { priceNoticeSentAt: null } : {}),
        stripeCustomerId: typeof sub.customer === 'string' ? sub.customer : sub.customer.id,
        stripeSubscriptionId: sub.id,
        subscriptionStatus: sub.status,
        subscriptionPeriodEnd: periodEnd ? new Date(periodEnd * 1000) : null,
        subscriptionCancelAtPeriodEnd: Boolean(sub.cancel_at_period_end || sub.cancel_at),
        introOfferUsedAt: salon.introOfferUsedAt ?? now,
        // Subscribing is the commitment a trial waits for; leave it set and a later lapse would read as "trial".
        ...(salon.billingOverride === 'TRIAL' && isLiveSubscription(sub.status) ? { billingOverride: null } : {}),
      },
    });
    this.logger.log(`business ${salon.id}: subscription ${sub.id} is ${sub.status}`);
    // Webhooks re-sync the same state many times; only a change is an event.
    if (sub.status !== salon.subscriptionStatus) {
      track('subscription_status_changed', null, {
        salon_id: salon.id,
        from: salon.subscriptionStatus,
        to: sub.status,
        plan: this.planOfPrice(sub.items?.data?.[0]?.price?.id) ?? salon.subscriptionPlan,
      });
    }
  }

  /**
   * Emails a business's managers a week before its discounted price ends
   * (the intro months or a promo), with the new price and how to cancel.
   * Auto-renewal laws in several states expect that notice before a
   * promotional price steps up. The `updateMany` is the claim, so two
   * instances never both send; `now` is a parameter so tests move the clock
   * on their own rows only.
   */
  async sweepPriceNotices(now = new Date()): Promise<number> {
    const due = await this.prisma.salon.findMany({
      where: {
        priceNoticeSentAt: null,
        discountEndsAt: { gt: now, lte: new Date(now.getTime() + PRICE_NOTICE_DAYS * 86_400_000) },
        subscriptionStatus: { in: ['active', 'trialing', 'past_due'] },
        subscriptionCancelAtPeriodEnd: false,
      },
      select: {
        id: true,
        name: true,
        timezone: true,
        discountEndsAt: true,
        subscriptionPlan: true,
        memberships: {
          where: { status: 'ACTIVE', roles: { has: 'MANAGER' } },
          select: { user: { select: { email: true, name: true } } },
        },
      },
    });
    let sent = 0;
    for (const salon of due) {
      const claim = await this.prisma.salon.updateMany({ where: { id: salon.id, priceNoticeSentAt: null }, data: { priceNoticeSentAt: now } });
      if (claim.count === 0) continue;
      for (const { user } of salon.memberships) {
        this.notifications.emit({
          type: 'billing.price_change',
          to: { email: user.email, name: user.name },
          data: {
            businessName: salon.name,
            endsAt: salon.discountEndsAt!.toISOString(),
            timezone: salon.timezone,
            priceCents: planPriceCents((salon.subscriptionPlan as SubscriptionPlan | null) ?? 'LEGACY'),
            link: `${this.config.get('WEB_URL')}/s/${salon.id}/settings/billing`,
          },
        });
      }
      sent += 1;
    }
    return sent;
  }

  /**
   * Moves subscriptions still on the old single $29 plan to the plan their
   * team size calls for, in two steps a month apart: first an email to the
   * managers with the plan, the price and the date; then, at least
   * PLAN_MIGRATION_NOTICE_DAYS later, the price change itself, unprorated, so
   * it first shows on the next renewal. A subscription still inside a
   * discount (its $1 months) is left until that ends: the old coupon would
   * otherwise make a cheaper plan free. Claimed with `updateMany`, like the
   * other sweeps.
   */
  async sweepPlanMigrations(now = new Date()): Promise<{ notified: number; moved: number }> {
    const done = { notified: 0, moved: 0 };
    if (!this.enforced || !this.tiersOn) return done;
    const legacy = await this.prisma.salon.findMany({
      where: {
        subscriptionStatus: { in: ['active', 'trialing', 'past_due'] },
        subscriptionCancelAtPeriodEnd: false,
        stripeSubscriptionId: { not: null },
        OR: [{ subscriptionPlan: 'LEGACY' }, { subscriptionPlan: null }],
        AND: [{ OR: [{ discountEndsAt: null }, { discountEndsAt: { lte: now } }] }],
      },
      select: {
        id: true,
        name: true,
        timezone: true,
        stripeSubscriptionId: true,
        planMigrationNoticeAt: true,
        memberships: {
          where: { status: 'ACTIVE', roles: { has: 'MANAGER' } },
          select: { user: { select: { email: true, name: true } } },
        },
      },
    });
    const noticeMs = PLAN_MIGRATION_NOTICE_DAYS * 86_400_000;
    for (const salon of legacy) {
      const plan = planForTeam(await this.bookableCount(salon.id, now));
      if (!salon.planMigrationNoticeAt) {
        const claim = await this.prisma.salon.updateMany({ where: { id: salon.id, planMigrationNoticeAt: null }, data: { planMigrationNoticeAt: now } });
        if (claim.count === 0) continue;
        for (const { user } of salon.memberships) {
          this.notifications.emit({
            type: 'billing.plan_change',
            to: { email: user.email, name: user.name },
            data: {
              businessName: salon.name,
              planName: PLAN_NAMES[plan],
              priceCents: PLANS[plan].priceCents,
              oldPriceCents: LEGACY_PLAN_PRICE_CENTS,
              effectiveAt: new Date(now.getTime() + noticeMs).toISOString(),
              timezone: salon.timezone,
              link: `${this.config.get('WEB_URL')}/s/${salon.id}/settings/billing`,
            },
          });
        }
        done.notified += 1;
      } else if (now.getTime() - salon.planMigrationNoticeAt.getTime() >= noticeMs) {
        try {
          await this.movePrice(salon.stripeSubscriptionId!, plan, false);
          done.moved += 1;
        } catch (err) {
          this.logger.error(`business ${salon.id}: could not move to ${plan}`, err instanceof Error ? err.stack : String(err));
        }
      }
    }
    return done;
  }

  private async assertEnabled() {
    if (!this.configured) throw new ServiceUnavailableException('Billing is not set up on this server');
    await this.recheckIfStale();
    // The detail is in the server log; a manager can do nothing with "No such price".
    if (this.problem) throw new ServiceUnavailableException('Payments aren’t available right now. Please try again later or contact support.');
  }

  private async salon(id: string) {
    const salon = await this.prisma.salon.findUnique({ where: { id } });
    if (!salon) throw new NotFoundException('Business not found');
    return salon;
  }
}
