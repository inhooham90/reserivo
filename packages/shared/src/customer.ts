import { z } from 'zod';
import { appointmentStatusSchema, phoneSchema } from './appointment';
import { emailSchema } from './auth';

/** Staff view of a salon customer. Contact fields and notes are omitted for designers. */
export const customerSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  hasAccount: z.boolean(),
  notes: z.string().nullable().optional(),
  tags: z.array(z.string()),
  /** Blocked by a manager: online booking is refused for this person's account and email. */
  blockedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Customer = z.infer<typeof customerSchema>;

export const tagSchema = z.string().trim().min(1).max(30);

export const createCustomerSchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: emailSchema.optional(),
  phone: phoneSchema.optional(),
  notes: z.string().trim().max(2000).optional(),
  tags: z.array(tagSchema).max(20).optional(),
});
export type CreateCustomerInput = z.infer<typeof createCustomerSchema>;

/** Managers may change anything; designers only notes and tags (the API enforces it). */
export const updateCustomerSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    email: emailSchema.nullable(),
    phone: phoneSchema.nullable(),
    notes: z.string().trim().max(2000).nullable(),
    tags: z.array(tagSchema).max(20),
  })
  .partial();
export type UpdateCustomerInput = z.infer<typeof updateCustomerSchema>;

export const customersQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  tag: tagSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type CustomersQuery = z.infer<typeof customersQuerySchema>;

/** Detail view: the record plus what the salon knows about the relationship. */
export const customerDetailSchema = customerSchema.extend({
  stats: z.object({
    visits: z.number().int(),
    noShows: z.number().int(),
    cancellations: z.number().int(),
    upcoming: z.number().int(),
    /**
     * The money figures (spentCents, tipCents, tippedVisits, avgTipPct) cover
     * the visits the viewer may see amounts for: all of them for a manager,
     * only their own for anyone else (see `history`). The counts around them
     * (visits, no-shows, cancellations, upcoming) cover the whole business.
     */
    spentCents: z.number().int(),
    /**
     * Tips recorded across those visits, in cents. Kept in the data, but no
     * screen shows it, for managers included (decided 2026-12-10): a running
     * total of what someone has tipped reads badly. Per-visit tips and the
     * average are fine.
     */
    tipCents: z.number().int(),
    /** How many completed visits have a tip recorded — the sample behind avgTipPct. */
    tippedVisits: z.number().int(),
    /**
     * Mean of each visit's tip as a percentage of that visit's price, so one
     * expensive service cannot dominate. Null until a tip has been recorded.
     */
    avgTipPct: z.number().nullable(),
    firstVisitAt: z.string().nullable(),
    lastVisitAt: z.string().nullable(),
  }),
  history: z.array(
    z.object({
      id: z.string(),
      startAt: z.string(),
      status: appointmentStatusSchema,
      serviceName: z.string(),
      /**
       * Null on another team member's visit when the viewer is not a manager:
       * everyone sees that a visit happened, with whom and how it ended, but
       * what a colleague charged and was tipped stays between them and the
       * managers. finalPriceCents and tipCents are null there too.
       */
      priceCents: z.number().int().nullable(),
      priceFrom: z.boolean(),
      /** What they were charged, when it differed from the listed price. */
      finalPriceCents: z.number().int().nullable(),
      tipCents: z.number().int().nullable(),
      /** Given back for this visit, as the business recorded it. Already taken off spentCents. */
      refundCents: z.number().int().nullable(),
      designerId: z.string(),
      designerName: z.string(),
    }),
  ),
});
export type CustomerDetail = z.infer<typeof customerDetailSchema>;
