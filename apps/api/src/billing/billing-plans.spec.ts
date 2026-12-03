import type { ConfigService } from '@nestjs/config';
import { PLAN_LIMIT_CODE, planFits, planForTeam } from '@reserivo/shared';
import { describe, expect, it, vi } from 'vitest';
import type { Env } from '../config/env.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { BillingService } from './billing.service.js';
import type { StripeClient } from './stripe.client.js';

const TIERS: Partial<Env> = {
  STRIPE_SECRET_KEY: 'sk_test',
  STRIPE_PRICE_ID: 'price_legacy',
  STRIPE_INTRO_COUPON_ID: 'coupon_legacy',
  STRIPE_PRICE_SOLO: 'price_solo',
  STRIPE_PRICE_TEAM: 'price_team',
  STRIPE_PRICE_STUDIO: 'price_studio',
  STRIPE_INTRO_COUPON_SOLO: 'coupon_solo',
  STRIPE_INTRO_COUPON_TEAM: 'coupon_team',
  STRIPE_INTRO_COUPON_STUDIO: 'coupon_studio',
  STRIPE_AUTOMATIC_TAX: 'false',
  MONA_MONTHLY_CAP_USD: 20,
  WEB_URL: 'https://morrri.com',
};

/** A service over one business with `members` people taking appointments and `invited` invitations out to more. */
function setup(salon: Record<string, unknown>, { members = 1, invited = 0, env = TIERS }: { members?: number; invited?: number; env?: Partial<Env> } = {}) {
  const row = {
    id: 's1',
    name: 'Glow',
    timezone: 'America/New_York',
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    subscriptionStatus: null,
    subscriptionPlan: null,
    subscriptionPeriodEnd: null,
    subscriptionCancelAtPeriodEnd: false,
    billingGraceUntil: null,
    billingOverride: null,
    introOfferUsedAt: null,
    discountEndsAt: null,
    ...salon,
  };
  const prisma = {
    salon: {
      findUnique: vi.fn().mockResolvedValue(row),
      findMany: vi.fn().mockResolvedValue([]),
      update: vi.fn().mockResolvedValue(row),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    salonMembership: { count: vi.fn().mockResolvedValue(members) },
    invitation: { count: vi.fn().mockResolvedValue(invited) },
  };
  const stripe = {
    createCheckoutSession: vi.fn().mockResolvedValue({ id: 'cs', url: 'https://checkout.stripe.com/x' }),
    findPromotionCode: vi.fn(),
    getSubscription: vi.fn().mockResolvedValue({ id: 'sub_1', status: 'active', customer: 'cus_1', items: { data: [{ id: 'si_1', price: { id: 'price_team' } }] } }),
    changePrice: vi.fn().mockResolvedValue({}),
  };
  const emit = vi.fn();
  const config = { get: (k: keyof Env) => env[k] } as unknown as ConfigService<Env, true>;
  const service = new BillingService(prisma as unknown as PrismaService, stripe as unknown as StripeClient, config, { emit } as unknown as NotificationsService);
  return { service, prisma, stripe, emit };
}
const checkoutParams = (stripe: { createCheckoutSession: ReturnType<typeof vi.fn> }) => stripe.createCheckoutSession.mock.calls[0][0] as Record<string, string>;

describe('plans by team size', () => {
  it('picks the smallest plan that covers the people taking appointments', () => {
    expect([1, 2, 9, 10, 40].map(planForTeam)).toEqual(['SOLO', 'TEAM', 'TEAM', 'STUDIO', 'STUDIO']);
    expect(planFits('SOLO', 2)).toBe(false);
    expect(planFits('STUDIO', 500)).toBe(true);
  });

  it('sells the plan the team needs, with that plan’s intro coupon', async () => {
    const solo = setup({});
    await solo.service.startCheckout('s1', {}, { email: 'o@x.test' });
    expect(checkoutParams(solo.stripe)).toMatchObject({ 'line_items[0][price]': 'price_solo', 'discounts[0][coupon]': 'coupon_solo' });

    // Three people working plus an invitation out to a fourth: Team.
    const team = setup({}, { members: 3, invited: 1 });
    await team.service.startCheckout('s1', {}, { email: 'o@x.test' });
    expect(checkoutParams(team.stripe)).toMatchObject({ 'line_items[0][price]': 'price_team', 'discounts[0][coupon]': 'coupon_team' });
  });

  it('lets a manager take a bigger plan at checkout, never one too small', async () => {
    const bigger = setup({});
    await bigger.service.startCheckout('s1', { plan: 'STUDIO' }, { email: 'o@x.test' });
    expect(checkoutParams(bigger.stripe)['line_items[0][price]']).toBe('price_studio');

    const tooSmall = setup({}, { members: 4 });
    await expect(tooSmall.service.startCheckout('s1', { plan: 'SOLO' }, { email: 'o@x.test' })).rejects.toThrow('doesn’t cover 4 people');
  });

  it('keeps selling the single old plan until the three prices are configured', async () => {
    const env = { ...TIERS, STRIPE_PRICE_SOLO: undefined, STRIPE_PRICE_TEAM: undefined, STRIPE_PRICE_STUDIO: undefined };
    const { service, stripe } = setup({}, { members: 12, env });
    expect(service.tiersOn).toBe(false);
    await service.startCheckout('s1', {}, { email: 'o@x.test' });
    expect(checkoutParams(stripe)).toMatchObject({ 'line_items[0][price]': 'price_legacy', 'discounts[0][coupon]': 'coupon_legacy' });
    // And nothing limits the team.
    await expect(service.assertRoomForBookable('s1')).resolves.toBeUndefined();
  });

  it('refuses a person beyond the plan, naming the plan that would fit', async () => {
    const live = { stripeSubscriptionId: 'sub_1', subscriptionStatus: 'active' };
    const solo = setup({ ...live, subscriptionPlan: 'SOLO' });
    const refusal = await solo.service.assertRoomForBookable('s1').catch((e) => e);
    expect(refusal.getStatus()).toBe(409);
    expect(refusal.getResponse()).toMatchObject({ code: PLAN_LIMIT_CODE, requiredPlan: 'TEAM' });
    expect(refusal.getResponse().message).toContain('Switch to Team ($39/month)');

    // Team holds nine: the ninth fits, the tenth needs Studio.
    await expect(setup({ ...live, subscriptionPlan: 'TEAM' }, { members: 8 }).service.assertRoomForBookable('s1')).resolves.toBeUndefined();
    const tenth = await setup({ ...live, subscriptionPlan: 'TEAM' }, { members: 9 }).service.assertRoomForBookable('s1').catch((e) => e);
    expect(tenth.getResponse()).toMatchObject({ requiredPlan: 'STUDIO' });

    // Accepting an invitation that is already in the count takes no extra place.
    await expect(setup({ ...live, subscriptionPlan: 'SOLO' }, { members: 0, invited: 1 }).service.assertRoomForBookable('s1', 1, 1)).resolves.toBeUndefined();
  });

  it('never limits Studio, the old plan, or a business that has not subscribed yet', async () => {
    const live = { stripeSubscriptionId: 'sub_1', subscriptionStatus: 'active' };
    await expect(setup({ ...live, subscriptionPlan: 'STUDIO' }, { members: 60 }).service.assertRoomForBookable('s1')).resolves.toBeUndefined();
    await expect(setup({ ...live, subscriptionPlan: 'LEGACY' }, { members: 60 }).service.assertRoomForBookable('s1')).resolves.toBeUndefined();
    await expect(setup({}, { members: 60 }).service.assertRoomForBookable('s1')).resolves.toBeUndefined();
  });

  it('changes plan only on request, prorated, and never to one too small', async () => {
    const live = { stripeSubscriptionId: 'sub_1', subscriptionStatus: 'active', subscriptionPlan: 'SOLO' };
    const { service, stripe } = setup(live);
    await service.changePlan('s1', 'TEAM');
    expect(stripe.changePrice).toHaveBeenCalledWith('sub_1', 'si_1', 'price_team', true);

    const crowded = setup({ ...live, subscriptionPlan: 'TEAM' }, { members: 3 });
    await expect(crowded.service.changePlan('s1', 'SOLO')).rejects.toThrow('doesn’t cover 3 people');
    expect(crowded.stripe.changePrice).not.toHaveBeenCalled();

    await expect(setup({}).service.changePlan('s1', 'TEAM')).rejects.toThrow('Subscribe first');
  });

  it('gives Mona the plan’s allowance', async () => {
    const live = { stripeSubscriptionId: 'sub_1', subscriptionStatus: 'active' };
    const usd = async (salon: Record<string, unknown>, env?: Partial<Env>) => (await setup(salon, { env }).service.monaAllowance('s1')).usd;
    expect(await usd({ ...live, subscriptionPlan: 'SOLO' })).toBe(5);
    expect(await usd({ ...live, subscriptionPlan: 'TEAM' })).toBe(20);
    expect(await usd({ ...live, subscriptionPlan: 'STUDIO' })).toBe(40);
    expect(await usd({ ...live, subscriptionPlan: 'LEGACY' })).toBe(20);
    expect(await usd({})).toBe(5); // not subscribed
  });

  it('gives a free account $1 of Mona and no plan limit, and refuses checkout', async () => {
    const free = setup({ billingOverride: 'FREE' }, { members: 30 });
    expect(await free.service.monaAllowance('s1')).toEqual({ usd: 1, free: true });
    // Also with billing off, so testing Mona in dev costs little.
    expect(await setup({ billingOverride: 'FREE' }, { env: { ...TIERS, STRIPE_SECRET_KEY: undefined } }).service.monaAllowance('s1')).toEqual({ usd: 1, free: true });
    await expect(free.service.assertRoomForBookable('s1')).resolves.toBeUndefined();
    await expect(free.service.startCheckout('s1', {}, { email: 'a@b.c' })).rejects.toThrow('free account');
    expect(free.stripe.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('ends a trial when the business subscribes', async () => {
    const { service, prisma } = setup({ billingOverride: 'TRIAL' });
    await service.syncSubscription({ id: 'sub_1', status: 'active', customer: 'cus_1', metadata: { salonId: 's1' }, items: { data: [{ id: 'si_1', price: { id: 'price_solo' } }] } });
    expect(prisma.salon.update.mock.calls[0][0].data.billingOverride).toBeNull();
  });

  it('records the plan from the subscription’s Stripe price', async () => {
    const { service, prisma } = setup({});
    await service.syncSubscription({ id: 'sub_1', status: 'active', customer: 'cus_1', metadata: { salonId: 's1' }, items: { data: [{ id: 'si_1', price: { id: 'price_studio' } }] } });
    expect(prisma.salon.update.mock.calls[0][0].data.subscriptionPlan).toBe('STUDIO');
    await service.syncSubscription({ id: 'sub_1', status: 'active', customer: 'cus_1', metadata: { salonId: 's1' }, items: { data: [{ id: 'si_1', price: { id: 'price_legacy' } }] } });
    expect(prisma.salon.update.mock.calls[1][0].data.subscriptionPlan).toBe('LEGACY');
  });
});

describe('moving subscriptions off the old single plan', () => {
  const now = new Date('2027-01-10T12:00:00Z');
  const legacyRow = (noticeAt: Date | null) => ({
    id: 's1',
    name: 'Glow',
    timezone: 'America/New_York',
    stripeSubscriptionId: 'sub_1',
    planMigrationNoticeAt: noticeAt,
    memberships: [{ user: { email: 'a@x.test', name: 'Ann' } }],
  });

  it('first tells the managers, with the plan for their team and a date 30 days out', async () => {
    const { service, prisma, stripe, emit } = setup({}, { members: 3 });
    prisma.salon.findMany.mockResolvedValue([legacyRow(null)]);
    expect(await service.sweepPlanMigrations(now)).toEqual({ notified: 1, moved: 0 });
    expect(emit.mock.calls[0][0]).toMatchObject({
      type: 'billing.plan_change',
      to: { email: 'a@x.test' },
      data: { planName: 'Team', priceCents: 3900, oldPriceCents: 2900, effectiveAt: '2027-02-09T12:00:00.000Z' },
    });
    expect(stripe.changePrice).not.toHaveBeenCalled();
    // Only subscriptions whose discount has ended are considered at all.
    expect(prisma.salon.findMany.mock.calls[0][0].where.AND).toEqual([{ OR: [{ discountEndsAt: null }, { discountEndsAt: { lte: now } }] }]);
  });

  it('moves the price only once 30 days have passed, without proration', async () => {
    const early = setup({}, { members: 1 });
    early.prisma.salon.findMany.mockResolvedValue([legacyRow(new Date('2026-12-20T12:00:00Z'))]);
    expect(await early.service.sweepPlanMigrations(now)).toEqual({ notified: 0, moved: 0 });
    expect(early.stripe.changePrice).not.toHaveBeenCalled();

    const due = setup({}, { members: 1 });
    due.prisma.salon.findMany.mockResolvedValue([legacyRow(new Date('2026-12-11T12:00:00Z'))]);
    expect(await due.service.sweepPlanMigrations(now)).toEqual({ notified: 0, moved: 1 });
    expect(due.stripe.changePrice).toHaveBeenCalledWith('sub_1', 'si_1', 'price_solo', false);
  });

  it('does nothing while the three plans are not configured', async () => {
    const env = { ...TIERS, STRIPE_PRICE_SOLO: undefined, STRIPE_PRICE_TEAM: undefined, STRIPE_PRICE_STUDIO: undefined };
    const { service, prisma } = setup({}, { env });
    expect(await service.sweepPlanMigrations(now)).toEqual({ notified: 0, moved: 0 });
    expect(prisma.salon.findMany).not.toHaveBeenCalled();
  });
});
