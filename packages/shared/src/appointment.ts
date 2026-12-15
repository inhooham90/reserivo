import { z } from 'zod';
import { appointmentDepositSchema } from './deposit';
import { emailSchema } from './auth';
import { localDateSchema } from './availability';
import { inviteTokenSchema } from './booking-invite';
import { LOCALES } from './locale';

export const AppointmentStatus = {
  PENDING: 'PENDING',
  CONFIRMED: 'CONFIRMED',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
  NO_SHOW: 'NO_SHOW',
} as const;
export type AppointmentStatus = (typeof AppointmentStatus)[keyof typeof AppointmentStatus];
export const appointmentStatusSchema = z.enum([
  AppointmentStatus.PENDING,
  AppointmentStatus.CONFIRMED,
  AppointmentStatus.COMPLETED,
  AppointmentStatus.CANCELLED,
  AppointmentStatus.NO_SHOW,
]);

/** Statuses that occupy the designer's time. Mirrors the DB exclusion constraint's WHERE clause. */
export const BLOCKING_STATUSES: readonly AppointmentStatus[] = ['PENDING', 'CONFIRMED'];

/**
 * How long after the start time staff may call an appointment a no-show.
 * Before that the customer is merely late, not absent.
 */
export const NO_SHOW_GRACE_MIN = 15;

/** The instant from which this appointment may be marked a no-show. */
export function noShowMarkableFrom(startAt: string | Date): Date {
  return new Date(new Date(startAt).getTime() + NO_SHOW_GRACE_MIN * 60_000);
}

/**
 * How the customer paid, recorded when staff complete an appointment. Optional
 * throughout: null means nobody wrote it down, not that the bill is unpaid.
 */
export const PaymentMethod = {
  CARD: 'CARD',
  CASH: 'CASH',
  GIFT_CARD: 'GIFT_CARD',
  MOBILE_PAY: 'MOBILE_PAY',
  /** A visit the client paid for ahead of time, e.g. ten haircuts. Nothing counts the visits left. */
  PACKAGE: 'PACKAGE',
  OTHER: 'OTHER',
} as const;
export type PaymentMethod = (typeof PaymentMethod)[keyof typeof PaymentMethod];
export const paymentMethodSchema = z.enum([
  PaymentMethod.CARD,
  PaymentMethod.CASH,
  PaymentMethod.GIFT_CARD,
  PaymentMethod.MOBILE_PAY,
  PaymentMethod.PACKAGE,
  PaymentMethod.OTHER,
]);

/** Display order is how often a salon reaches for each one. */
export const PAYMENT_METHODS: readonly PaymentMethod[] = [
  PaymentMethod.CARD,
  PaymentMethod.CASH,
  PaymentMethod.GIFT_CARD,
  PaymentMethod.MOBILE_PAY,
  PaymentMethod.PACKAGE,
  PaymentMethod.OTHER,
];
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  CARD: 'Card',
  CASH: 'Cash',
  GIFT_CARD: 'Gift card',
  MOBILE_PAY: 'Mobile pay',
  PACKAGE: 'Prepaid package',
  OTHER: 'Other',
};

/** Why a discount was given. Recorded beside the amount so discounts can be reported apart from other price changes. */
export const DISCOUNT_REASONS = ['CASH', 'PROMOTION', 'OTHER'] as const;
export const discountReasonSchema = z.enum(DISCOUNT_REASONS);
export type DiscountReason = z.infer<typeof discountReasonSchema>;

/** How a tip was paid, which is often not how the service was: a card payment with a cash tip. */
export const TIP_METHODS = ['CARD', 'CASH'] as const;
export const tipMethodSchema = z.enum(TIP_METHODS);
export type TipMethod = z.infer<typeof tipMethodSchema>;

/**
 * Part of a tip passed to someone else, such as whoever washed the hair. A
 * typed name, not a membership: an assistant has no role here (DESIGNER would
 * list them for booking, MANAGER would hand them the business). What is not
 * shared out stays with the appointment's team member.
 */
export const MAX_TIP_SHARES = 5;
export const tipShareSchema = z.object({
  name: z.string().trim().min(1).max(60),
  cents: z.number().int().min(1).max(1_000_000),
});
export type TipShare = z.infer<typeof tipShareSchema>;
export const tipSharesSchema = z.array(tipShareSchema).max(MAX_TIP_SHARES);

export const REFUND_REASON_MAX = 300;
/** Records money the business gave back for a finished visit. Moves nothing: that happens on their own terminal. */
export const recordRefundSchema = z.object({
  amountCents: z.number().int().min(1).max(1_000_000),
  reason: z.string().trim().min(1).max(REFUND_REASON_MAX),
});
export type RecordRefundInput = z.infer<typeof recordRefundSchema>;

/**
 * The instant from which this appointment may be marked complete. A service
 * that has not started cannot have been delivered, so the gate is the start
 * time itself — no grace, unlike a no-show.
 */
export function completableFrom(startAt: string | Date): Date {
  return new Date(startAt);
}

// ---------- Availability queries ----------

export const availabilityQuerySchema = z.object({
  designerId: z.uuid(),
  serviceId: z.uuid(),
  from: localDateSchema,
  /** How many days from `from`, inclusive. */
  days: z.coerce.number().int().min(1).max(31).default(7),
  /**
   * Staff only: leave this appointment out of the busy set. Rescheduling asks
   * "where could this go?", and an appointment always collides with itself —
   * without this you could not nudge one by fifteen minutes. The public route
   * ignores it, so it can never be used to surface someone else's slot.
   */
  excludeAppointmentId: z.uuid().optional(),
  /** Public only: a booking invitation token. Required when the business books by invitation only. */
  invite: inviteTokenSchema.optional(),
});
export type AvailabilityQuery = z.infer<typeof availabilityQuerySchema>;

export const slotSchema = z.object({
  /** ISO-8601 UTC instant. Send this back verbatim when booking. */
  startAt: z.string(),
  /** Local minutes from midnight, for display without another conversion. */
  startMinutes: z.number().int(),
});
export type Slot = z.infer<typeof slotSchema>;

export const daySlotsSchema = z.object({ date: localDateSchema, slots: z.array(slotSchema) });
export type DaySlots = z.infer<typeof daySlotsSchema>;

export const availabilityResponseSchema = z.object({
  timezone: z.string(),
  durationMin: z.number().int(),
  days: z.array(daySlotsSchema),
});
export type AvailabilityResponse = z.infer<typeof availabilityResponseSchema>;

// ---------- Public booking ----------

/** Lenient on formatting — "(555) 010-2020", "+1 555 010 2020", "555.010.2020" all pass. Normalisation is Phase 3's job. */
export const phoneSchema = z
  .string()
  .trim()
  .min(7)
  .max(25)
  .regex(/^\+?[\d(][\d\s().-]*\d$/, 'Enter a valid phone number');

/** Online booking asks for a number so the business can call about a no-show or a change. Staff bookings may leave it out. */
const requiredPhoneSchema = z.string({ error: 'Enter your phone number' }).trim().min(1, 'Enter your phone number').pipe(phoneSchema);

export const bookAppointmentSchema = z.object({
  designerId: z.uuid(),
  serviceId: z.uuid(),
  startAt: z.iso.datetime(),
  customer: z.object({
    name: z.string().trim().min(1).max(100),
    email: emailSchema,
    phone: requiredPhoneSchema,
    /** Express consent to be texted. Required by the TCPA before any automated SMS. */
    smsConsent: z.boolean().optional(),
  }),
  notes: z.string().trim().max(500).optional(),
  /** A booking invitation token, from `?invite=` on the booking page. */
  invite: inviteTokenSchema.optional(),
  /** Cloudflare Turnstile response, when bot checking is configured (TURNSTILE_SECRET_KEY). */
  turnstileToken: z.string().max(2048).optional(),
  /** The page's language, so a deposit payment returns to the booking page in it. */
  locale: z.enum(LOCALES).optional(),
});
export type BookAppointmentInput = z.infer<typeof bookAppointmentSchema>;

/**
 * How long a guest has to click the confirmation link before the held slot is
 * released. Long enough to find the email, short enough that fake addresses
 * cannot keep a calendar full.
 */
export const BOOKING_CONFIRM_MINUTES = 30;

export const confirmBookingSchema = z.object({ token: z.string().min(20).max(200) });
export type ConfirmBookingInput = z.infer<typeof confirmBookingSchema>;

/**
 * "Anyone available". Every team member owns their own copy of a service, so
 * the booking page sends the same service as each of them offers it, one id
 * per person, and the server picks who is free. Twenty is more team members
 * than any business on the page would list.
 */
export const MAX_ANYONE_SERVICES = 20;
const anyServiceIdsSchema = z.array(z.uuid()).min(1).max(MAX_ANYONE_SERVICES);

export const anyAvailabilityQuerySchema = availabilityQuerySchema
  .omit({ designerId: true, serviceId: true, excludeAppointmentId: true })
  .extend({
    // A query string carries a list as "a,b,c".
    serviceIds: z.preprocess((v) => (typeof v === 'string' ? v.split(',').filter(Boolean) : v), anyServiceIdsSchema),
  });
export type AnyAvailabilityQuery = z.infer<typeof anyAvailabilityQuerySchema>;

export const bookAnyAppointmentSchema = bookAppointmentSchema
  .omit({ designerId: true, serviceId: true })
  .extend({ serviceIds: anyServiceIdsSchema });
export type BookAnyAppointmentInput = z.infer<typeof bookAnyAppointmentSchema>;

/** What a customer sees about their own booking. Designer is shown by display name only. */
export const customerAppointmentSchema = z.object({
  id: z.string(),
  status: appointmentStatusSchema,
  startAt: z.string(),
  endAt: z.string(),
  serviceName: z.string(),
  priceCents: z.number().int(),
  /** Snapshot: priceCents is where the price starts ("starting at"). */
  priceFrom: z.boolean(),
  designerId: z.string(),
  designerName: z.string(),
  /** phone and address are the business's public contact details: how a client changes a booking they can no longer cancel. */
  salon: z.object({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    timezone: z.string(),
    phone: z.string().nullable(),
    address: z.string().nullable(),
  }),
  /** Latest instant the customer may still self-cancel; null when the window has passed. */
  cancellableUntil: z.string().nullable(),
  notes: z.string().nullable(),
  /**
   * Set while a guest booking waits for its email confirmation (status
   * PENDING): the moment the slot is released if nobody clicks the link.
   */
  confirmBy: z.string().nullable(),
  /** The deposit on this booking, or null when none was asked for. */
  deposit: appointmentDepositSchema.nullable(),
  /**
   * Only in the answer to an online booking that takes a deposit: Stripe's
   * payment page. The booking is held PENDING until it is paid there.
   */
  checkoutUrl: z.string().nullable().optional(),
});
export type CustomerAppointment = z.infer<typeof customerAppointmentSchema>;

// ---------- Staff ----------

export const staffAppointmentsQuerySchema = z.object({
  from: localDateSchema,
  to: localDateSchema,
  designerId: z.uuid().optional(),
});
export type StaffAppointmentsQuery = z.infer<typeof staffAppointmentsQuerySchema>;

/** Either pick an existing customer or describe a new one. */
export const staffBookAppointmentSchema = z
  .object({
    designerId: z.uuid(),
    serviceId: z.uuid(),
    startAt: z.iso.datetime(),
    customerId: z.uuid().optional(),
    customer: z
      .object({
        name: z.string().trim().min(1).max(100),
        email: emailSchema.optional(),
        phone: phoneSchema.optional(),
      })
      .optional(),
    internalNotes: z.string().trim().max(1000).optional(),
    /** false: no confirmation email, for copying bookings over from an old book. Reminders still go out. Absent means send it. */
    notifyClient: z.boolean().optional(),
    /** Absent: worked out from the client's history here. Staff correct it for a regular who is new only to Morrri. */
    firstVisit: z.boolean().optional(),
  })
  .refine((v) => Boolean(v.customerId) !== Boolean(v.customer), {
    message: 'Provide customerId or customer, not both',
    path: ['customerId'],
  });
export type StaffBookAppointmentInput = z.infer<typeof staffBookAppointmentSchema>;

export const PRICE_NOTE_MAX = 300;

export const updateAppointmentSchema = z
  .object({
    /** CONFIRMED is only accepted to undo a no-show; other final states stay final. */
    status: z.enum(['COMPLETED', 'NO_SHOW', 'CANCELLED', 'CONFIRMED']),
    cancelReason: z.string().trim().max(300),
    internalNotes: z.string().trim().max(1000).nullable(),
    /** Reschedule. Re-checked against the exclusion constraint. */
    startAt: z.iso.datetime(),
    /** Managers only: give an open appointment to another team member who offers the same menu item. */
    designerId: z.uuid(),
    firstVisit: z.boolean(),
    /** Accepted when completing, or afterwards to correct the record. Null clears it. */
    paymentMethod: paymentMethodSchema.nullable(),
    /** Tip in cents, same rules as paymentMethod. Null clears it; 0 records "no tip". */
    tipCents: z.number().int().min(0).max(1_000_000).nullable(),
    /**
     * What they were actually charged, when not the listed price; null means the
     * listed price. Unlike the tip, it can be set while the service is under
     * way (from its start time), because the person doing the work is the one
     * who adds the extra treatment or finds the longer hair, and usually not
     * the one who takes the money.
     */
    finalPriceCents: z.number().int().min(0).max(1_000_000).nullable(),
    /** Why the price changed ("added a toner", "hair past the shoulders"). Same gate as finalPriceCents; staff only. */
    priceNote: z.string().trim().max(PRICE_NOTE_MAX).nullable(),
    /**
     * Taken off the price, and already reflected in finalPriceCents, which
     * stays what was actually charged: the price before it is the two added
     * together. So it is only accepted together with finalPriceCents.
     */
    discountCents: z.number().int().min(0).max(1_000_000).nullable(),
    discountReason: discountReasonSchema.nullable(),
    /** Both need a tip above zero, and are cleared with it. */
    tipMethod: tipMethodSchema.nullable(),
    tipShares: tipSharesSchema.nullable(),
    /**
     * With status CANCELLED: keep a paid deposit instead of refunding it. Only
     * accepted inside the cancel window (a late cancellation); otherwise a
     * business canceling always refunds.
     */
    keepDeposit: z.boolean(),
  })
  .partial()
  .refine((v) => v.discountCents === undefined || v.finalPriceCents !== undefined, {
    message: 'Send the final price with the discount',
    path: ['discountCents'],
  });
export type UpdateAppointmentInput = z.infer<typeof updateAppointmentSchema>;

/** Staff view. `customer.email`/`phone` are present only for managers. */
export const staffAppointmentSchema = z.object({
  id: z.string(),
  designerId: z.string(),
  status: appointmentStatusSchema,
  source: z.enum(['ONLINE', 'STAFF']),
  startAt: z.string(),
  endAt: z.string(),
  bufferMin: z.number().int(),
  serviceId: z.string().nullable(),
  serviceName: z.string(),
  priceCents: z.number().int(),
  /** Snapshot: priceCents is where the price starts ("starting at"), not the final price. */
  priceFrom: z.boolean(),
  durationMin: z.number().int(),
  /** Snapshot: other appointments may overlap this one. */
  allowsDoubleBooking: z.boolean(),
  /** How the customer paid. Null when nobody recorded it. */
  paymentMethod: paymentMethodSchema.nullable(),
  /** Tip in cents. Null when nobody recorded one, 0 when they recorded none. */
  tipCents: z.number().int().nullable(),
  /** What they were actually charged. Null: the listed price (priceCents). */
  finalPriceCents: z.number().int().nullable(),
  /** Why the price changed, written by staff during or after the service. Never shown to the client. */
  priceNote: z.string().nullable(),
  /** Taken off the price; finalPriceCents already has it subtracted. Null: none. */
  discountCents: z.number().int().nullable(),
  discountReason: discountReasonSchema.nullable(),
  tipMethod: tipMethodSchema.nullable(),
  tipShares: z.array(tipShareSchema).nullable(),
  /**
   * A refund the business recorded. Everyone on the schedule sees that there
   * was one; amount, reason and who recorded it follow the same rule as other
   * amounts, so they are null on a colleague's appointment.
   */
  refund: z
    .object({
      at: z.string(),
      amountCents: z.number().int().nullable(),
      reason: z.string().nullable(),
      by: z.string().nullable(),
    })
    .nullable(),
  /** The client's first visit to this business, as far as Morrri knows or staff corrected it. */
  firstVisit: z.boolean(),
  /** Not contact data, so every staff member sees it. Null when no deposit was asked for. */
  deposit: appointmentDepositSchema.nullable(),
  /** The last moment a client could cancel online: inside it, a business canceling may keep the deposit. */
  cancelWindowStartsAt: z.string(),
  customer: z.object({
    id: z.string(),
    name: z.string(),
    email: z.string().nullable().optional(),
    phone: z.string().nullable().optional(),
  }),
  notes: z.string().nullable(),
  internalNotes: z.string().nullable(),
  cancelReason: z.string().nullable(),
  createdAt: z.string(),
});
export type StaffAppointment = z.infer<typeof staffAppointmentSchema>;

/** First visits per team member in one calendar month (business time zone), for managers sharing out new clients. */
export const firstVisitsQuerySchema = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM') });
export type FirstVisitsQuery = z.infer<typeof firstVisitsQuerySchema>;
export const firstVisitCountSchema = z.object({
  designerId: z.string(),
  total: z.number().int(),
  /** Of those, booked by staff rather than by the client online, who chose for themselves. */
  byStaff: z.number().int(),
});
export type FirstVisitCount = z.infer<typeof firstVisitCountSchema>;
