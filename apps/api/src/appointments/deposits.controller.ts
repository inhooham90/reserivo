import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
  type RawBodyRequest,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import {
  requestDepositSchema,
  type ConnectRedirect,
  type CustomerAppointment,
  type DepositPayment,
  type RequestDepositInput,
  type StaffAppointment,
} from '@reserivo/shared';
import type { Request } from 'express';
import type { StripeEvent } from '../billing/stripe.client.js';
import { verifyStripeSignature } from '../billing/stripe-signature.js';
import { Public } from '../common/decorators/public.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import type { Env } from '../config/env.js';
import { DepositsService } from '../deposits/deposits.service.js';
import { SalonRoles, Tenant } from '../tenancy/salon-roles.decorator.js';
import type { TenantContext } from '../tenancy/tenant.types.js';
import { AppointmentsService } from './appointments.service.js';

/** A Checkout session id as Stripe writes it into the return URL. */
function sessionId(raw: string): string {
  if (!/^cs_[A-Za-z0-9_]{10,250}$/.test(raw)) throw new BadRequestException('Not a payment session');
  return raw;
}

/**
 * The client's side of a deposit. Public: a guest has no account. What
 * protects them is that each takes something only the payer holds (Stripe's
 * session id in the return URL, the booking id they were just given, or the
 * emailed pay token), and that settling always re-reads the session from
 * Stripe rather than believing the caller.
 */
@Controller('public/deposits')
export class PublicDepositsController {
  constructor(private readonly appointments: AppointmentsService) {}

  /** Back from Stripe's page: record the payment now rather than wait for the webhook. */
  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 30 } })
  @HttpCode(200)
  @Post('sessions/:sessionId/settle')
  settle(@Param('sessionId') raw: string): Promise<CustomerAppointment> {
    return this.appointments.settleDeposit(sessionId(raw));
  }

  /** "Back" on Stripe's page: give the held slot up at once. */
  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 30 } })
  @HttpCode(204)
  @Post('holds/:appointmentId/release')
  async release(@Param('appointmentId', new ParseUUIDPipe()) appointmentId: string): Promise<void> {
    await this.appointments.abandonDeposit(appointmentId);
  }

  /** The /pay/{token} page that staff's deposit request links to. */
  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 30 } })
  @Get('pay/:token')
  payment(@Param('token') token: string): Promise<DepositPayment> {
    return this.appointments.depositPayment(token);
  }

  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @HttpCode(200)
  @Post('pay/:token/checkout')
  checkout(@Param('token') token: string): Promise<ConnectRedirect> {
    return this.appointments.depositPaymentCheckout(token);
  }
}

/** Staff's side: ask for a deposit on a booking they made, or give one back. */
@Controller('salons/:salonId/appointments/:id/deposit')
export class StaffDepositsController {
  constructor(private readonly appointments: AppointmentsService) {}

  /** Whoever manages the appointment (assertCanManageMember in the service). The client's address never reaches them. */
  @SalonRoles('MANAGER', 'DESIGNER')
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @HttpCode(200)
  @Post('request')
  request(
    @Tenant() tenant: TenantContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(requestDepositSchema)) body: RequestDepositInput,
  ): Promise<StaffAppointment> {
    return this.appointments.requestDeposit(tenant, id, body);
  }

  /** Managers only: it is the business's money. */
  @SalonRoles('MANAGER')
  @HttpCode(200)
  @Post('refund')
  refund(@Tenant() tenant: TenantContext, @Param('id', new ParseUUIDPipe()) id: string): Promise<StaffAppointment> {
    return this.appointments.refundDeposit(tenant, id);
  }
}

/**
 * Stripe → us, for events on businesses' connected accounts. A separate
 * endpoint from the subscription webhook, with its own signing secret, because
 * Stripe sends Connect events only to a Connect endpoint. Under
 * /billing/webhook so the audit interceptor skips it like the other one.
 */
@Controller('billing/webhook')
export class ConnectWebhookController {
  constructor(
    private readonly appointments: AppointmentsService,
    private readonly deposits: DepositsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  @Public()
  @SkipThrottle()
  @HttpCode(200)
  @Post('connect')
  async webhook(@Req() req: RawBodyRequest<Request>, @Headers('stripe-signature') signature: string | undefined): Promise<{ received: true }> {
    const secret = this.config.get('STRIPE_CONNECT_WEBHOOK_SECRET');
    if (!secret || !req.rawBody) throw new ServiceUnavailableException();
    if (!verifyStripeSignature(req.rawBody, signature, secret, Math.floor(Date.now() / 1000))) {
      throw new UnauthorizedException('Bad signature');
    }
    const event = JSON.parse(req.rawBody.toString('utf8')) as StripeEvent;
    const obj = event.data.object as StripeEvent['data']['object'] & { refunded?: boolean };
    const account = event.account;

    switch (event.type) {
      case 'account.updated':
        if (account ?? obj.id) await this.deposits.syncAccount((account ?? obj.id)!);
        break;
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded':
        if (account && obj.id) await this.appointments.settleDepositFromWebhook(obj.id, account);
        break;
      case 'charge.refunded': {
        // Only a full refund, made in the business's own Stripe dashboard. A
        // partial one leaves the deposit recorded as paid.
        const pi = typeof obj.payment_intent === 'string' ? obj.payment_intent : obj.payment_intent?.id;
        if (pi && obj.refunded) await this.deposits.markRefundedByPaymentIntent(pi);
        break;
      }
    }
    return { received: true };
  }
}
