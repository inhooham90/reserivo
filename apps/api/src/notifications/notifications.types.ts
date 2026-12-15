/**
 * The outbound-message seam. Rule that every transport must honour: a message
 * addressed to a DESIGNER never carries customer contact fields — only the
 * customer's display name. Bodies of relayed chat messages are never emailed
 * either; the email is a nudge with a link.
 */
export interface Recipient {
  email: string | null;
  name: string;
}

export type NotificationEvent =
  | {
      type: 'appointment.booked' | 'appointment.cancelled' | 'appointment.rescheduled';
      to: Recipient;
      data: {
        appointmentId: string;
        salonName: string;
        designerName: string;
        /** On a reschedule, what moved. Absent reads as the time. */
        timeChanged?: boolean;
        designerChanged?: boolean;
        serviceName: string;
        startAt: string;
        /** The end of the service, for an "Add to calendar" link. */
        endAt?: string;
        timezone: string;
        /** The business's public contact details, so the client can reach them to change it. */
        salonPhone?: string | null;
        salonAddress?: string | null;
        /** The deposit on it, if any: paid (kept, on a cancellation) or refunded. */
        deposit?: { cents: number; status: 'AWAITING' | 'REQUESTED' | 'PAID' | 'REFUNDED' } | null;
      };
    }
  | {
      /**
       * Staff asked the client to pay a deposit on a booking they made. `link`
       * is the /pay/{token} page and is never logged. The terms are the
       * built-in rule (from cancelWindowHours) plus the business's own words.
       */
      type: 'appointment.deposit_request';
      to: Recipient;
      data: {
        appointmentId: string;
        salonName: string;
        designerName: string;
        serviceName: string;
        startAt: string;
        timezone: string;
        salonPhone?: string | null;
        salonAddress?: string | null;
        amountCents: number;
        priceCents: number;
        cancelWindowHours: number;
        depositPolicy: string | null;
        link: string;
      };
    }
  | {
      /** Account links. `link` carries a single-use token and is never logged. */
      type: 'auth.verify_email' | 'auth.password_reset';
      to: Recipient;
      data: { link: string; expiresInMinutes: number };
    }
  | {
      type: 'appointment.reminder';
      to: Recipient;
      data: {
        appointmentId: string;
        salonName: string;
        designerName: string;
        serviceName: string;
        startAt: string;
        timezone: string;
        salonPhone?: string | null;
        salonAddress?: string | null;
        endAt?: string;
        /** How far ahead this reminder is going out, so the wording can match. */
        hoursBefore: number;
        /** Where the customer can cancel or reschedule. */
        link: string;
      };
    }
  | {
      /**
       * A guest's online booking, held until they click. `link` carries a
       * single-use token and is never logged.
       */
      type: 'appointment.confirm_request';
      to: Recipient;
      data: {
        salonName: string;
        designerName: string;
        serviceName: string;
        startAt: string;
        timezone: string;
        link: string;
        expiresInMinutes: number;
      };
    }
  | {
      /**
       * After a completed visit: please rate the team member. `link` is the
       * /review/{token} page and is never logged. `unsubscribeLink` is the
       * client's unsubscribe page for this business; this is the one
       * transactional-looking email a client can turn off there.
       */
      type: 'appointment.review_request';
      to: Recipient;
      data: {
        appointmentId: string;
        salonName: string;
        designerName: string;
        serviceName: string;
        startAt: string;
        timezone: string;
        link: string;
        unsubscribeLink: string;
      };
    }
  | {
      /** A business invited this person to book online. */
      type: 'booking.invite';
      to: Recipient;
      data: { salonName: string; link: string; expiresAt: string | null; timezone: string };
    }
  | {
      /**
       * A manager invited this address to join the business's team. `link` is
       * the /invite/{token} page (only its hash is stored) and is never logged
       * outside the dev transport.
       */
      type: 'team.invite';
      to: Recipient;
      data: { salonName: string; inviterName: string; link: string; expiresAt: string; timezone: string };
    }
  | {
      /** A site admin approved this account's business request. */
      type: 'business.approved';
      to: Recipient;
      data: { businessName: string; link: string };
    }
  | {
      /** A week before a business's discounted price ends: the new price, the date, how to cancel. */
      type: 'billing.price_change';
      to: Recipient;
      data: { businessName: string; endsAt: string; timezone: string; priceCents: number; link: string };
    }
  | {
      /** Thirty days before a subscription on the old single plan moves to a plan by team size. */
      type: 'billing.plan_change';
      to: Recipient;
      data: {
        businessName: string;
        planName: string;
        priceCents: number;
        oldPriceCents: number;
        /** The change applies from the first renewal on or after this. */
        effectiveAt: string;
        timezone: string;
        link: string;
      };
    }
  | {
      type: 'message.received';
      to: Recipient;
      data: {
        conversationId: string;
        /** Display name of the sender as the recipient should see it. */
        fromName: string;
        salonName: string;
        /** Absolute URL to the thread in the recipient's own UI. */
        link: string;
      };
    };

export interface NotificationTransport {
  send(event: NotificationEvent): Promise<void>;
}

export const NOTIFICATION_TRANSPORT = Symbol('NOTIFICATION_TRANSPORT');
