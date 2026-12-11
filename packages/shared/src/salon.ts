import { z } from 'zod';
import { businessAddressSchema } from './address';
import { designerRatingSchema } from './rating';
import { salonRolesSchema } from './roles';

/**
 * Paths the web app already owns at the root. A salon taking one of these
 * would be shadowed by the static route and its booking page would never load.
 *
 * The language codes are here for the same reason: `/ko/glow-salon` puts the
 * locale in the first segment, so a salon named "ko" would be indistinguishable
 * from Korean. English is reserved too even though it is unprefixed today, so
 * switching to a prefix for every language stays a one-line change.
 */
const RESERVED_SLUGS = new Set([
  'accessibility',
  'admin',
  'api',
  'appointments',
  'confirm',
  'dashboard',
  'en',
  'es',
  'forgot-password',
  'invite',
  'ko',
  'login',
  'messages',
  'pay',
  'pricing',
  'privacy',
  'register',
  'reset-password',
  'review',
  's',
  'settings',
  'sms',
  'terms',
  'u',
  'verify-email',
  'zh',
]);

/** URL-safe identifier used at /{slug}. Lowercase letters, digits, single hyphens. */
export const salonSlugSchema = z
  .string()
  .min(3)
  .max(50)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, numbers and single hyphens')
  .refine((slug) => !RESERVED_SLUGS.has(slug), { message: 'That address is reserved — pick another' });

/** IANA zone like "America/Los_Angeles". Validated against the runtime's zone list. */
export const timezoneSchema = z.string().refine(
  (tz) => {
    try {
      Intl.DateTimeFormat(undefined, { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  },
  { message: 'Unknown time zone' },
);

/** Booking policies, editable by managers. Defaults match the Prisma schema. */
/** PUBLIC: anyone with the booking page. INVITE_ONLY: only a booking invitation link (personal or shared). */
export const BOOKING_MODES = ['PUBLIC', 'INVITE_ONLY'] as const;
export type BookingMode = (typeof BOOKING_MODES)[number];

/** New businesses start here: enough for a regular, too few to fill a calendar. */
export const DEFAULT_MAX_UPCOMING_PER_CLIENT = 2;
export const MAX_UPCOMING_PER_CLIENT_CEILING = 20;

export const salonPoliciesSchema = z.object({
  /** Slot grid in minutes. */
  slotIntervalMin: z.number().int().min(5).max(60).multipleOf(5),
  /** Minimum notice for an online booking, in minutes. */
  leadTimeMin: z.number().int().min(0).max(7 * 24 * 60),
  /** How far ahead customers may book. */
  maxAdvanceDays: z.number().int().min(1).max(365),
  /** How many hours before the start a customer may still self-cancel. */
  cancelWindowHours: z.number().int().min(0).max(24 * 14),
  /** Hours before the start to remind the customer. Empty turns reminders off. */
  reminderHoursBefore: z
    .array(z.number().int().min(1).max(168))
    .max(3)
    .transform((hours) => Array.from(new Set(hours)).sort((a, b) => b - a)),
  /** Who may book online: anyone with the page, or only people holding a booking invitation. */
  bookingMode: z.enum(BOOKING_MODES),
  /**
   * Most upcoming bookings one client may hold online at once (matched by
   * account or email). Null is no limit. Staff bookings ignore it.
   */
  maxUpcomingPerClient: z.number().int().min(1).max(MAX_UPCOMING_PER_CLIENT_CEILING).nullable(),
  /**
   * Email clients after a completed visit asking them to rate the team member
   * (rating.ts, REVIEW_REQUEST_*). On for new businesses. Turning it on never
   * reaches back: only visits that end after the switch are asked about.
   */
  reviewRequests: z.boolean(),
});
export type SalonPolicies = z.infer<typeof salonPoliciesSchema>;

/** An empty field clears the value rather than storing "". */
const blankToNull = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);

/**
 * The business's public phone number. Free-form within reason (US numbers are
 * written every which way), so it is checked for shape, not parsed: digits and
 * the usual punctuation, at least seven digits.
 */
export const businessPhoneSchema = z.preprocess(
  blankToNull,
  z
    .string()
    .trim()
    .max(30)
    .regex(/^\+?[\d\s().\-]+$/, 'Use digits and + ( ) - . only')
    .refine((v) => v.replace(/\D/g, '').length >= 7, 'That number looks too short')
    .nullable(),
);

export const createSalonSchema = z.object({
  name: z.string().trim().min(1).max(120),
  slug: salonSlugSchema,
  timezone: timezoneSchema,
  /** Solo operators and owner-stylists: the creator is also a bookable designer. */
  takesAppointments: z.boolean().default(true),
  /** Pre-filled from an approved business request; editable later under Contact details. */
  phone: businessPhoneSchema.optional(),
  address: businessAddressSchema.optional(),
});

export type CreateSalonInput = z.infer<typeof createSalonSchema>;

/** `tel:` link for a number written however the business wrote it. */
export const telHref = (phone: string) => `tel:${phone.replace(/[^\d+]/g, '')}`;

/** A maps search for the address: opens Google Maps on the web and the maps app on phones. */
export const mapsHref = (address: string) =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address.replace(/\s*\n\s*/g, ', '))}`;

export const updateSalonSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    timezone: timezoneSchema,
    phone: businessPhoneSchema,
    /** All four parts, or null to clear. */
    address: businessAddressSchema.nullable(),
  })
  .extend(salonPoliciesSchema.shape)
  .partial();
export type UpdateSalonInput = z.infer<typeof updateSalonSchema>;

/** Every salon payload carries its policies; the booking UI needs them too. */
export const salonSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    timezone: z.string(),
    /** Public contact details, shown to clients on the booking page, their reservations and in emails. */
    phone: z.string().nullable(),
    /** One line, composed by `formatAddress`: what every reader shows. */
    address: z.string().nullable(),
    /** The same address in parts, for the settings form. Parts are null when unset or saved before the split. */
    addressParts: z.object({
      line: z.string().nullable(),
      city: z.string().nullable(),
      state: z.string().nullable(),
      zip: z.string().nullable(),
    }),
    createdAt: z.string(),
  })
  .extend(salonPoliciesSchema.shape);
export type Salon = z.infer<typeof salonSchema>;

export const salonMembershipSchema = z.object({
  id: z.string(),
  salonId: z.string(),
  userId: z.string(),
  roles: salonRolesSchema,
  displayName: z.string(),
});
export type SalonMembership = z.infer<typeof salonMembershipSchema>;

/** What a logged-in user sees in their salon switcher. */
export const mySalonSchema = salonSchema.extend({ roles: salonRolesSchema });
export type MySalon = z.infer<typeof mySalonSchema>;

/** The booking page payload: salon + opening hours + bookable team + their live services. No contact fields, ever. */
export const publicSalonSchema = salonSchema.extend({
  /** False while the business has no live subscription (see billing.ts): the page shows a notice instead of the flow. */
  acceptingBookings: z.boolean(),
  /** Deposits are being taken here (connected to Stripe and switched on). Each service says how much. */
  depositsActive: z.boolean(),
  /** The business's own words about deposits, shown under the built-in rule. Null when none, or when deposits are off. */
  depositPolicy: z.string().nullable(),
  hours: z.array(z.object({ weekday: z.number().int(), startMinutes: z.number().int(), endMinutes: z.number().int() })),
  designers: z.array(
    z.object({
      id: z.string(),
      displayName: z.string(),
      bio: z.string().nullable(),
      photoUrl: z.string().nullable(),
      /// Prior-weighted score; see rating.ts. Every designer has one.
      rating: designerRatingSchema,
      services: z.array(
        z.object({
          id: z.string(),
          /** The business menu item: the same service across team members ("anyone available"). */
          menuItemId: z.string(),
          name: z.string(),
          category: z.string().nullable(),
          description: z.string().nullable(),
          priceCents: z.number().int(),
          /** "Starting at": the least it costs. */
          priceFrom: z.boolean(),
          durationMin: z.number().int(),
          /** What booking it costs up front. Null when it takes no deposit, or deposits are off. */
          depositCents: z.number().int().nullable(),
        }),
      ),
    }),
  ),
});
export type PublicSalon = z.infer<typeof publicSalonSchema>;
