import { isLiveSubscription, type BillingState } from '@reserivo/shared';

/** The Salon columns that decide whether a business can take online bookings. */
export interface SalonBillingFields {
  stripeSubscriptionId: string | null;
  subscriptionStatus: string | null;
  billingGraceUntil: Date | null;
  /** FREE or TRIAL from a site admin; null lets Stripe decide. */
  billingOverride: string | null;
}

export function billingState(salon: SalonBillingFields, now: Date): BillingState {
  if (salon.billingOverride === 'FREE') return 'free';
  if (isLiveSubscription(salon.subscriptionStatus)) return salon.subscriptionStatus === 'past_due' ? 'pastDue' : 'active';
  // Trial outranks grace: it is an admin's decision that this sign-up hasn't committed yet.
  if (salon.billingOverride === 'TRIAL') return 'trial';
  if (salon.billingGraceUntil && salon.billingGraceUntil > now) return 'grace';
  return salon.stripeSubscriptionId ? 'inactive' : 'none';
}

/**
 * Whether the public booking page takes new bookings. With billing off (no
 * Stripe keys: development, tests) every business does, except one an admin
 * put on trial: that is a decision about the business, not about Stripe.
 * Staff bookings never go through this: a paused business can still record
 * walk-ins.
 */
export function acceptsOnlineBookings(salon: SalonBillingFields, now: Date, enforced: boolean): boolean {
  const state = billingState(salon, now);
  if (state === 'free') return true;
  if (state === 'trial') return false;
  if (!enforced) return true;
  return state === 'active' || state === 'pastDue' || state === 'grace';
}
