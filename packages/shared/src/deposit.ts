import { z } from 'zod';

/**
 * Deposits: money a client pays when booking, to the business's own Stripe
 * account (Stripe Connect, Standard accounts, direct charges, no platform fee).
 * Optional per business and per service; nothing here exists for a business
 * that never connects Stripe.
 *
 * What happens to a paid deposit follows from the appointment, never from a
 * separate setting, so the rule a client reads is the rule the system runs:
 *
 *   - the client cancels online (only possible before the cancel window closes): refunded
 *   - the business cancels: refunded, unless it is already inside the window and staff choose to keep it
 *   - no-show or completed: kept (completed: it counts toward the price)
 *   - a manager may refund it in full at any time
 */

/** How a service's deposit is set. NONE is the default: deposits are opt-in. */
export const DEPOSIT_TYPES = ['NONE', 'FIXED', 'PERCENT'] as const;
export type DepositType = (typeof DEPOSIT_TYPES)[number];

/** Stripe refuses a USD charge under 50 cents. */
export const MIN_DEPOSIT_CENTS = 50;

/**
 * Where a deposit stands on an appointment.
 *   AWAITING  an online booking is held while the client is on Stripe's page
 *   REQUESTED staff emailed a payment link for a booking they made; unpaid
 *   PAID      paid; whether it was then kept follows from the appointment's status
 *   REFUNDED  given back in full
 */
export const DEPOSIT_STATUSES = ['AWAITING', 'REQUESTED', 'PAID', 'REFUNDED'] as const;
export type DepositStatus = (typeof DEPOSIT_STATUSES)[number];

/**
 * Stripe's shortest Checkout expiry is 30 minutes. The slot is held a few
 * minutes longer than the session, so a payment made in the last second whose
 * webhook arrives late still finds its booking waiting rather than released.
 */
export const DEPOSIT_CHECKOUT_MINUTES = 30;
export const DEPOSIT_HOLD_MINUTES = 35;

/** The business's own words about deposits, shown under the built-in rule. */
export const DEPOSIT_POLICY_MAX = 500;

/** The deposit a service asks for at its price, or null when it asks for none. */
export function depositCentsFor(priceCents: number, type: DepositType, value: number | null): number | null {
  if (type === 'NONE' || value === null || priceCents <= 0) return null;
  const cents = type === 'FIXED' ? value : Math.round((priceCents * value) / 100);
  return Math.min(cents, priceCents);
}

/** Why a deposit setting cannot be saved for this price, or null when it can. */
export function depositProblem(priceCents: number, type: DepositType, value: number | null | undefined): string | null {
  if (type === 'NONE') return null;
  if (value === null || value === undefined) return 'Enter the deposit amount';
  if (priceCents < MIN_DEPOSIT_CENTS) return 'A service needs a price of at least $0.50 to take a deposit';
  if (type === 'PERCENT') {
    if (value < 1 || value > 100) return 'A percentage deposit must be between 1% and 100%';
    if (Math.round((priceCents * value) / 100) < MIN_DEPOSIT_CENTS) return 'That percentage comes to less than $0.50';
    return null;
  }
  if (value < MIN_DEPOSIT_CENTS) return 'A deposit must be at least $0.50';
  if (value > priceCents) return 'A deposit cannot be more than the price';
  return null;
}

/** The deposit fields of a service, as stored and as edited. */
export const serviceDepositShape = {
  depositType: z.enum(DEPOSIT_TYPES),
  /** Cents for FIXED, a whole percentage for PERCENT, null for NONE. */
  depositValue: z.number().int().min(0).max(1_000_000).nullable(),
};

/** A deposit as an appointment carries it. */
export const appointmentDepositSchema = z.object({
  cents: z.number().int(),
  status: z.enum(DEPOSIT_STATUSES),
  paidAt: z.string().nullable(),
  refundedAt: z.string().nullable(),
});
export type AppointmentDeposit = z.infer<typeof appointmentDepositSchema>;

// ---------- Settings → Payments (managers) ----------

/**
 * off      the platform has no Stripe key (dev, tests): deposits cannot exist
 * none     not connected
 * pending  connected, but Stripe cannot take charges yet (onboarding unfinished or under review)
 * ready    charges enabled
 */
/** pending: Stripe wants something from the business; verifying: it has everything and is checking. */
export const CONNECT_STATES = ['off', 'none', 'pending', 'verifying', 'ready'] as const;
export type ConnectState = (typeof CONNECT_STATES)[number];

export const paymentsStatusSchema = z.object({
  connect: z.enum(CONNECT_STATES),
  /** The master switch: no deposit is asked for while it is off, whatever the services say. */
  depositsEnabled: z.boolean(),
  depositPolicy: z.string().nullable(),
  /** Deposits are actually being taken: connected, ready and switched on. */
  active: z.boolean(),
});
export type PaymentsStatus = z.infer<typeof paymentsStatusSchema>;

const blankToNull = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);

export const updatePaymentsSchema = z
  .object({
    depositsEnabled: z.boolean(),
    depositPolicy: z.preprocess(blankToNull, z.string().trim().max(DEPOSIT_POLICY_MAX).nullable()),
  })
  .partial()
  .refine((v) => v.depositsEnabled !== undefined || v.depositPolicy !== undefined, { message: 'Nothing to update' });
export type UpdatePaymentsInput = z.infer<typeof updatePaymentsSchema>;

export const connectRedirectSchema = z.object({ url: z.string() });
export type ConnectRedirect = z.infer<typeof connectRedirectSchema>;

// ---------- Staff actions ----------

/** A payment link for a booking staff made. The amount defaults to the service's deposit. */
export const requestDepositSchema = z.object({
  amountCents: z.number().int().min(MIN_DEPOSIT_CENTS).max(1_000_000).optional(),
});
export type RequestDepositInput = z.infer<typeof requestDepositSchema>;

// ---------- The pay page (/pay/{token}) and the return from Stripe ----------

export const depositPaymentSchema = z.object({
  /** open: payable. paid / refunded: already settled. closed: canceled, started, or no longer requested. */
  state: z.enum(['open', 'paid', 'refunded', 'closed']),
  amountCents: z.number().int(),
  salon: z.object({ name: z.string(), slug: z.string(), timezone: z.string(), cancelWindowHours: z.number().int() }),
  serviceName: z.string(),
  designerName: z.string(),
  startAt: z.string(),
  priceCents: z.number().int(),
  priceFrom: z.boolean(),
  depositPolicy: z.string().nullable(),
});
export type DepositPayment = z.infer<typeof depositPaymentSchema>;

export const depositTokenSchema = z.object({ token: z.string().min(20).max(200) });
