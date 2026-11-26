import { z } from 'zod';
import { emailSchema } from './auth';

/*
 * Booking invitations: how a business that has turned open booking off
 * (bookingMode INVITE_ONLY) still takes online bookings, and how any business
 * can hand someone a link.
 *
 * PERSONAL: emailed to one address, single use, expires. The booking must be
 *   made with that address, and because the link arrived in that inbox, the
 *   booking needs no further email confirmation.
 * LINK: a shareable URL (Instagram DM, text, a flyer), any number of uses
 *   unless the business revokes it or it expires. Bookings through it are
 *   ordinary guest bookings: capped per client and confirmed by email.
 *
 * Unlike team invitations, the raw token IS stored: a share link has to be
 * copyable again from settings, and all it unlocks is the booking form, which
 * a PUBLIC business shows to everyone anyway.
 */

export const BOOKING_INVITE_KINDS = ['PERSONAL', 'LINK'] as const;
export type BookingInviteKind = (typeof BOOKING_INVITE_KINDS)[number];

/** A personal invitation lasts two weeks; a share link until revoked unless given an expiry. */
export const PERSONAL_INVITE_DAYS = 14;

export const inviteTokenSchema = z.string().trim().min(16).max(64).regex(/^[A-Za-z0-9_-]+$/);

export const createBookingInviteSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('PERSONAL'),
    email: emailSchema,
    /** Pre-fills the booking form. */
    name: z.string().trim().min(1).max(100).optional(),
  }),
  z.object({
    kind: z.literal('LINK'),
    /** For the business's own reference, e.g. "Instagram bio". */
    label: z.string().trim().min(1).max(60).optional(),
    /** Null or absent: until revoked. */
    expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
  }),
]);
export type CreateBookingInviteInput = z.infer<typeof createBookingInviteSchema>;

export type BookingInviteState = 'active' | 'used' | 'expired' | 'revoked';

/** As staff see it in settings. */
export interface BookingInvite {
  id: string;
  kind: BookingInviteKind;
  /** The link to share or that was emailed. */
  url: string;
  label: string | null;
  email: string | null;
  name: string | null;
  useCount: number;
  maxUses: number | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  createdByName: string | null;
  state: BookingInviteState;
}

/** What the booking page learns from a token: enough to pre-fill, nothing about who sent it. */
export interface PublicBookingInvite {
  kind: BookingInviteKind;
  email: string | null;
  name: string | null;
}
