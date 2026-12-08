import { Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DEPOSIT_CHECKOUT_MINUTES,
  depositCentsFor,
  type DepositType,
  type PaymentsStatus,
  type UpdatePaymentsInput,
} from '@reserivo/shared';
import { StripeRequestError, StripeClient, type StripeAccount, type StripeCheckoutSession } from '../billing/stripe.client.js';
import type { Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** The salon columns deposits read. */
export type DepositSalon = {
  id: string;
  stripeAccountId: string | null;
  stripeChargesEnabled: boolean;
  depositsEnabled: boolean;
};

/** What the app keeps of a connected account, from whatever Stripe last said. */
function accountColumns(account: StripeAccount) {
  const due = account.requirements?.currently_due?.length ?? 0;
  return { stripeChargesEnabled: account.charges_enabled, stripeNeedsInfo: !account.details_submitted || due > 0 };
}

/** What settling a paid Checkout session did. */
export type SettleOutcome =
  /** Recorded as paid now. `confirmed`: an online booking that was held for it is now CONFIRMED. */
  | { kind: 'paid'; appointmentId: string; confirmed: boolean }
  /** Already recorded (a second webhook, or the return page after the webhook). */
  | { kind: 'already'; appointmentId: string }
  /** Paid, but the booking was gone (released, cancelled) or already paid: given straight back. */
  | { kind: 'refunded'; appointmentId: string }
  /** Not paid (yet). */
  | { kind: 'unpaid'; appointmentId: string };

const piId = (pi: StripeCheckoutSession['payment_intent']) => (typeof pi === 'string' ? pi : (pi?.id ?? null));

/**
 * Deposits: the business's own Stripe account (Connect, Standard) and every
 * movement of deposit money. Charges are *direct* charges on that account,
 * made with the platform key plus a Stripe-Account header, so the money,
 * refunds and disputes are the business's, and no platform fee is taken.
 *
 * This service owns the Stripe calls and the deposit columns. Whether an
 * appointment is confirmed, and what the client is told, stay with
 * AppointmentsService, which calls in here.
 *
 * Every state change is a conditional update that claims the row first, so a
 * webhook and the return page settling the same payment, or two managers
 * pressing Refund, act once.
 */
@Injectable()
export class DepositsService {
  private readonly logger = new Logger('Deposits');

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: StripeClient,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /**
   * Deposits need the platform's Stripe key and the Connect webhook's secret.
   * Requiring the secret too is the switch: production already has the key for
   * subscriptions, and offering "Connect Stripe" before Connect is set up in the
   * dashboard would fail for every manager who tried it.
   */
  get configured(): boolean {
    return Boolean(this.config.get('STRIPE_SECRET_KEY')) && Boolean(this.config.get('STRIPE_CONNECT_WEBHOOK_SECRET'));
  }

  /** Deposits are being taken: the platform can, the business connected a ready account, and switched them on. */
  isActive(salon: DepositSalon): boolean {
    return this.configured && Boolean(salon.stripeAccountId) && salon.stripeChargesEnabled && salon.depositsEnabled;
  }

  /** What booking this service costs up front, or null when nothing is asked for. */
  depositFor(salon: DepositSalon, service: { priceCents: number; depositType: DepositType; depositValue: number | null }): number | null {
    if (!this.isActive(salon)) return null;
    return depositCentsFor(service.priceCents, service.depositType, service.depositValue);
  }

  // ---------- Settings → Payments ----------

  async status(salonId: string): Promise<PaymentsStatus> {
    return this.toStatus(await this.salon(salonId));
  }

  async update(salonId: string, input: UpdatePaymentsInput): Promise<PaymentsStatus> {
    const row = await this.prisma.salon.update({
      where: { id: salonId },
      data: {
        ...(input.depositsEnabled !== undefined ? { depositsEnabled: input.depositsEnabled } : {}),
        ...(input.depositPolicy !== undefined ? { depositPolicy: input.depositPolicy } : {}),
      },
    });
    return this.toStatus(row);
  }

  /**
   * Stripe's onboarding for this business. The account is created on the first
   * press and kept, so leaving halfway and pressing again resumes rather than
   * starting a second account. A business that already has Stripe signs in to
   * it inside the same flow.
   */
  async connectLink(salonId: string, managerEmail: string): Promise<{ url: string }> {
    this.assertConfigured();
    const salon = await this.salon(salonId);
    let account = salon.stripeAccountId;
    if (!account) {
      account = (await this.stripe.createAccount(managerEmail, salon.id)).id;
      // Only if still unset: two managers pressing at once keep the first account.
      const { count } = await this.prisma.salon.updateMany({ where: { id: salon.id, stripeAccountId: null }, data: { stripeAccountId: account } });
      if (!count) account = (await this.salon(salonId)).stripeAccountId!;
    }
    const back = `${this.config.get('WEB_URL')}/s/${salon.id}/settings/payments`;
    return this.stripe.createAccountLink(account, `${back}?connect=refresh`, `${back}?connect=return`);
  }

  /** Re-reads the account from Stripe: on return from onboarding, and on the Connect webhook. */
  async refreshAccount(salonId: string): Promise<PaymentsStatus> {
    const salon = await this.salon(salonId);
    if (!this.configured || !salon.stripeAccountId) return this.toStatus(salon);
    const account = await this.stripe.getAccount(salon.stripeAccountId);
    const row = await this.prisma.salon.update({ where: { id: salon.id }, data: accountColumns(account) });
    return this.toStatus(row);
  }

  /** account.updated: whatever Stripe now says about charges. */
  async syncAccount(accountId: string): Promise<void> {
    const account = await this.stripe.getAccount(accountId);
    await this.prisma.salon.updateMany({ where: { stripeAccountId: accountId }, data: accountColumns(account) });
  }

  // ---------- Money ----------

  /**
   * A Checkout session on the business's account for this appointment's
   * deposit, recorded as the appointment's latest session. `expiresAt` is at
   * least Stripe's 30 minutes.
   */
  async createCheckout(args: {
    appointmentId: string;
    salonId: string;
    account: string;
    amountCents: number;
    productName: string;
    productDescription: string;
    customerEmail: string | null;
    successUrl: string;
    cancelUrl: string;
  }): Promise<string> {
    const expiresAt = Math.floor(Date.now() / 1000) + DEPOSIT_CHECKOUT_MINUTES * 60 + 30;
    const session = await this.stripe.createCheckoutSession(
      {
        mode: 'payment',
        'line_items[0][quantity]': '1',
        'line_items[0][price_data][currency]': 'usd',
        'line_items[0][price_data][unit_amount]': String(args.amountCents),
        'line_items[0][price_data][product_data][name]': args.productName,
        'line_items[0][price_data][product_data][description]': args.productDescription,
        ...(args.customerEmail ? { customer_email: args.customerEmail } : {}),
        client_reference_id: args.appointmentId,
        'metadata[appointmentId]': args.appointmentId,
        'metadata[salonId]': args.salonId,
        'payment_intent_data[metadata][appointmentId]': args.appointmentId,
        'payment_intent_data[description]': `${args.productName}: ${args.productDescription}`,
        expires_at: String(expiresAt),
        success_url: args.successUrl,
        cancel_url: args.cancelUrl,
      },
      { account: args.account },
    );
    await this.prisma.appointment.update({ where: { id: args.appointmentId }, data: { depositCheckoutSessionId: session.id } });
    return session.url;
  }

  /** Settles a Checkout session found by id, reading it from Stripe rather than trusting whoever handed us the id. */
  async settleSessionId(sessionId: string, account?: string): Promise<SettleOutcome | null> {
    const row = await this.prisma.appointment.findUnique({
      where: { depositCheckoutSessionId: sessionId },
      select: { salon: { select: { stripeAccountId: true } } },
    });
    const acct = account ?? row?.salon.stripeAccountId;
    if (!acct || !this.configured) return null;
    let session: StripeCheckoutSession;
    try {
      session = await this.stripe.getCheckoutSession(sessionId, acct);
    } catch (err) {
      if (err instanceof StripeRequestError && err.status === 404) return null;
      throw err;
    }
    return this.settle(session, acct);
  }

  /**
   * A paid session. Claims the appointment (deposit AWAITING or REQUESTED on a
   * booking still open), then confirms an online booking that was held for it.
   * Anything else that was paid (the hold was released, the booking cancelled,
   * a second tab paid twice) is refunded at once: money is never kept for a
   * booking that does not stand.
   */
  async settle(session: StripeCheckoutSession, account: string, now = new Date()): Promise<SettleOutcome | null> {
    const appointmentId = session.metadata?.appointmentId;
    if (!appointmentId) return null;
    const pi = piId(session.payment_intent);
    if (session.payment_status !== 'paid' || !pi) return { kind: 'unpaid', appointmentId };

    const { count } = await this.prisma.appointment.updateMany({
      where: { id: appointmentId, depositStatus: { in: ['AWAITING', 'REQUESTED'] }, status: { in: ['PENDING', 'CONFIRMED'] } },
      data: {
        depositStatus: 'PAID',
        depositPaymentIntentId: pi,
        depositPaidAt: now,
        ...(session.amount_total ? { depositCents: session.amount_total } : {}),
      },
    });
    if (count) {
      // An online booking held PENDING for its payment. The release sweep
      // skips paid rows, so it cannot slip away between these two updates.
      const confirmed = await this.prisma.appointment.updateMany({
        where: { id: appointmentId, status: 'PENDING', depositStatus: 'PAID' },
        data: { status: 'CONFIRMED', confirmBy: null },
      });
      return { kind: 'paid', appointmentId, confirmed: confirmed.count > 0 };
    }

    const row = await this.prisma.appointment.findUnique({ where: { id: appointmentId }, select: { depositPaymentIntentId: true } });
    if (row?.depositPaymentIntentId === pi) return { kind: 'already', appointmentId };
    this.logger.warn(`Refunding ${pi}: paid for appointment ${appointmentId}, which no longer takes it`);
    await this.stripe.createRefund(pi, account, `refund-${pi}`);
    // Recorded on the booking when nothing else was paid for it, so the client
    // sees "refunded" rather than a booking that silently vanished.
    await this.prisma.appointment.updateMany({
      where: { id: appointmentId, depositStatus: { in: ['AWAITING', 'REQUESTED'] } },
      data: { depositStatus: 'REFUNDED', depositPaymentIntentId: pi, depositPaidAt: now, depositRefundedAt: now },
    });
    return { kind: 'refunded', appointmentId };
  }

  /**
   * The client left Stripe's page without paying: end the session so it can no
   * longer be paid, and give the slot back. If it was in fact paid in the
   * meantime, it is settled instead. Only touches a hold still waiting.
   */
  async abandon(appointmentId: string, now = new Date()): Promise<SettleOutcome | 'released' | null> {
    const row = await this.prisma.appointment.findFirst({
      where: { id: appointmentId, status: 'PENDING', depositStatus: 'AWAITING' },
      select: { depositCheckoutSessionId: true, salon: { select: { stripeAccountId: true } } },
    });
    if (!row) return null;
    const account = row.salon.stripeAccountId;
    if (row.depositCheckoutSessionId && account && this.configured) {
      const session = await this.stripe.getCheckoutSession(row.depositCheckoutSessionId, account);
      if (session.status === 'complete') return this.settle(session, account, now);
      if (session.status === 'open') {
        try {
          await this.stripe.expireCheckoutSession(session.id, account);
        } catch (err) {
          // Completed between the read and the expiry: settle it after all.
          if (!(err instanceof StripeRequestError)) throw err;
          return this.settle(await this.stripe.getCheckoutSession(session.id, account), account, now);
        }
      }
    }
    const { count } = await this.prisma.appointment.updateMany({
      where: { id: appointmentId, status: 'PENDING', depositStatus: 'AWAITING' },
      data: { status: 'CANCELLED', cancelledAt: now, cancelReason: DEPOSIT_UNPAID_REASON },
    });
    return count ? 'released' : null;
  }

  /**
   * A full refund of a paid deposit. The row is claimed first, so two presses
   * (or a cancel racing a Refund) refund once, and the Stripe call carries an
   * idempotency key for the same reason. A Stripe failure puts it back to PAID.
   */
  async refund(appointmentId: string, now = new Date()): Promise<boolean> {
    const row = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      select: { depositStatus: true, depositPaymentIntentId: true, salon: { select: { stripeAccountId: true } } },
    });
    if (row?.depositStatus !== 'PAID' || !row.depositPaymentIntentId || !row.salon.stripeAccountId) return false;
    const { count } = await this.prisma.appointment.updateMany({
      where: { id: appointmentId, depositStatus: 'PAID' },
      data: { depositStatus: 'REFUNDED', depositRefundedAt: now },
    });
    if (!count) return false;
    try {
      await this.stripe.createRefund(row.depositPaymentIntentId, row.salon.stripeAccountId, `refund-${row.depositPaymentIntentId}`);
    } catch (err) {
      await this.prisma.appointment.updateMany({
        where: { id: appointmentId, depositStatus: 'REFUNDED' },
        data: { depositStatus: 'PAID', depositRefundedAt: null },
      });
      throw err;
    }
    return true;
  }

  /** charge.refunded on a connected account: a full refund made in the business's own Stripe dashboard. */
  async markRefundedByPaymentIntent(paymentIntent: string, now = new Date()): Promise<void> {
    await this.prisma.appointment.updateMany({
      where: { depositPaymentIntentId: paymentIntent, depositStatus: 'PAID' },
      data: { depositStatus: 'REFUNDED', depositRefundedAt: now },
    });
  }

  assertConfigured(): void {
    if (!this.configured) throw new ServiceUnavailableException('Payments aren’t available on this server');
  }

  private toStatus(salon: DepositSalon & { depositPolicy: string | null; stripeNeedsInfo: boolean }): PaymentsStatus {
    const connect = !this.configured
      ? 'off'
      : !salon.stripeAccountId
        ? 'none'
        : salon.stripeChargesEnabled
          ? 'ready'
          : salon.stripeNeedsInfo
            ? 'pending'
            : 'verifying';
    return { connect, depositsEnabled: salon.depositsEnabled, depositPolicy: salon.depositPolicy, active: this.isActive(salon) };
  }

  private async salon(id: string) {
    const salon = await this.prisma.salon.findUnique({ where: { id } });
    if (!salon) throw new NotFoundException('Business not found');
    return salon;
  }
}

/** cancelReason of an online booking whose client left Stripe's page without paying. */
export const DEPOSIT_UNPAID_REASON = 'Deposit not paid';
