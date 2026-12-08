import { z } from 'zod';
import { depositProblem, serviceDepositShape } from './deposit';

/**
 * A service has to be longer than this before it can be marked
 * double-bookable. The point of the flag is processing time — color
 * developing, a perm setting — and a short service has none.
 */
export const DOUBLE_BOOKING_MIN_DURATION_MIN = 35;

export const canAllowDoubleBooking = (durationMin: number): boolean => durationMin > DOUBLE_BOOKING_MIN_DURATION_MIN;

/**
 * A business menu item's identity: names that match this key (case and spacing
 * ignored) are one item, unique per business. Adding a service by name finds
 * its item by this key.
 */
export const serviceNameKey = (name: string): string => name.trim().toLocaleLowerCase().replace(/\s+/g, ' ');

/** Prices are integer cents (USD for now); durations are whole minutes. */
export const serviceSchema = z.object({
  id: z.string(),
  salonId: z.string(),
  designerId: z.string(),
  /** The business menu item this is one team member's offering of. */
  menuItemId: z.string(),
  name: z.string(),
  category: z.string().nullable(),
  description: z.string().nullable(),
  priceCents: z.number().int(),
  /** "Starting at": priceCents is the least it costs (a perm on long hair costs more). The menu item's. */
  priceFrom: z.boolean(),
  durationMin: z.number().int(),
  bufferMin: z.number().int(),
  active: z.boolean(),
  /** Another appointment may share this time — the designer is not hands-on throughout. */
  allowsDoubleBooking: z.boolean(),
  ...serviceDepositShape,
  sortOrder: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Service = z.infer<typeof serviceSchema>;

/**
 * The editable fields, with no defaults. Zod 4 applies a field's default even
 * inside `.partial()`, so building the update schema from one with defaults
 * filled in every field the caller left out: a PATCH of the price alone reset
 * the buffer to 0, turned double booking off and re-activated the service
 * (Mona's update_service sent exactly such patches). Defaults belong on create only.
 */
const serviceFields = z.object({
  name: z.string().trim().min(1).max(120),
  category: z.string().trim().max(60).nullable().optional(),
  description: z.string().trim().max(1000).nullable().optional(),
  priceCents: z.number().int().min(0).max(1_000_000),
  priceFrom: z.boolean(),
  /** 5-minute steps keep slot math sane and match how salons actually book. */
  durationMin: z.number().int().min(5).max(600).multipleOf(5),
  bufferMin: z.number().int().min(0).max(120).multipleOf(5),
  active: z.boolean(),
  allowsDoubleBooking: z.boolean(),
  ...serviceDepositShape,
});

export const createServiceSchema = serviceFields.extend({
  /** Managers set this to create on a designer's behalf; designers may omit it. */
  designerId: z.string().optional(),
  /** Left out, it is the menu item's starting buffer. */
  bufferMin: serviceFields.shape.bufferMin.optional(),
  active: serviceFields.shape.active.default(true),
  allowsDoubleBooking: serviceFields.shape.allowsDoubleBooking.default(false),
  priceFrom: serviceFields.shape.priceFrom.default(false),
  /** Deposits are opt-in: NONE unless a member turns one on (Edit form, never the guided setup). */
  depositType: serviceFields.shape.depositType.default('NONE'),
  depositValue: serviceFields.shape.depositValue.default(null),
});
export type CreateServiceInput = z.infer<typeof createServiceSchema>;

/** Rejects the flag on a service too short to have any downtime in it. */
export function assertDoubleBookingAllowed(durationMin: number, allowsDoubleBooking: boolean | undefined): string | null {
  if (!allowsDoubleBooking || canAllowDoubleBooking(durationMin)) return null;
  return `Only services longer than ${DOUBLE_BOOKING_MIN_DURATION_MIN} minutes can be double booked`;
}

export const createServiceInputSchema = createServiceSchema.superRefine((v, ctx) => {
  const problem = assertDoubleBookingAllowed(v.durationMin, v.allowsDoubleBooking);
  if (problem) ctx.addIssue({ code: 'custom', message: problem, path: ['allowsDoubleBooking'] });
  const deposit = depositProblem(v.priceCents, v.depositType, v.depositValue);
  if (deposit) ctx.addIssue({ code: 'custom', message: deposit, path: ['depositValue'] });
});

/** A whole menu at once, from the guided setup. Enough for any real menu, small enough to review on one screen. */
export const MAX_SERVICES_PER_BATCH = 50;

export const createServicesInputSchema = z.object({
  designerId: z.string().optional(),
  services: z
    .array(
      createServiceSchema.omit({ designerId: true, depositType: true, depositValue: true }).superRefine((v, ctx) => {
        const problem = assertDoubleBookingAllowed(v.durationMin, v.allowsDoubleBooking);
        if (problem) ctx.addIssue({ code: 'custom', message: problem, path: ['allowsDoubleBooking'] });
      }),
    )
    .min(1)
    .max(MAX_SERVICES_PER_BATCH),
});
export type CreateServicesInput = z.infer<typeof createServicesInputSchema>;

export const updateServiceSchema = serviceFields.partial().extend({
  sortOrder: z.number().int().min(0).optional(),
});
export type UpdateServiceInput = z.infer<typeof updateServiceSchema>;

/**
 * The fields that belong to the menu item, not to a team member: changing one
 * through a service changes the item, and every copy of it (managers only).
 */
export const MENU_ITEM_FIELDS = ['name', 'category', 'description', 'priceFrom', 'allowsDoubleBooking', 'depositType', 'depositValue'] as const;

/** The business menu: what the business offers. Team members choose items from it. */
export const menuItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  category: z.string().nullable(),
  description: z.string().nullable(),
  /** Where a team member's price and duration start when they add the item. */
  defaultPriceCents: z.number().int(),
  priceFrom: z.boolean(),
  defaultDurationMin: z.number().int(),
  defaultBufferMin: z.number().int(),
  allowsDoubleBooking: z.boolean(),
  ...serviceDepositShape,
  sortOrder: z.number().int(),
  /** Membership ids of the team members who offer it. */
  offeredBy: z.array(z.string()),
});
export type MenuItem = z.infer<typeof menuItemSchema>;

const menuItemFields = z.object({
  name: serviceFields.shape.name,
  category: serviceFields.shape.category,
  description: serviceFields.shape.description,
  defaultPriceCents: serviceFields.shape.priceCents,
  priceFrom: serviceFields.shape.priceFrom,
  defaultDurationMin: serviceFields.shape.durationMin,
  defaultBufferMin: serviceFields.shape.bufferMin,
  allowsDoubleBooking: serviceFields.shape.allowsDoubleBooking,
  ...serviceDepositShape,
});

const menuItemRefine = (v: Partial<z.infer<typeof menuItemFields>>, ctx: z.RefinementCtx) => {
  if (v.defaultDurationMin !== undefined) {
    const problem = assertDoubleBookingAllowed(v.defaultDurationMin, v.allowsDoubleBooking);
    if (problem) ctx.addIssue({ code: 'custom', message: problem, path: ['allowsDoubleBooking'] });
  }
  if (v.defaultPriceCents !== undefined && v.depositType !== undefined) {
    const deposit = depositProblem(v.defaultPriceCents, v.depositType, v.depositValue);
    if (deposit) ctx.addIssue({ code: 'custom', message: deposit, path: ['depositValue'] });
  }
};

/** New menu items, from the guided setup. `offerTo`: also add them, at the defaults, to that team member. */
export const createMenuItemsSchema = z.object({
  items: z
    .array(
      menuItemFields
        .extend({
          defaultBufferMin: menuItemFields.shape.defaultBufferMin.default(0),
          allowsDoubleBooking: menuItemFields.shape.allowsDoubleBooking.default(false),
          priceFrom: menuItemFields.shape.priceFrom.default(false),
          depositType: menuItemFields.shape.depositType.default('NONE'),
          depositValue: menuItemFields.shape.depositValue.default(null),
        })
        .superRefine(menuItemRefine),
    )
    .min(1)
    .max(MAX_SERVICES_PER_BATCH),
  offerTo: z.string().optional(),
});
export type CreateMenuItemsInput = z.infer<typeof createMenuItemsSchema>;

/** A manager's change to an item. Copied onto every team member's copy of it. */
export const updateMenuItemSchema = menuItemFields.partial().extend({ sortOrder: z.number().int().min(0).optional() }).superRefine(menuItemRefine);
export type UpdateMenuItemInput = z.infer<typeof updateMenuItemSchema>;

/** What a customer sees on the booking page. */
export const publicServiceSchema = serviceSchema.pick({
  id: true,
  designerId: true,
  menuItemId: true,
  name: true,
  category: true,
  description: true,
  priceCents: true,
  priceFrom: true,
  durationMin: true,
});
export type PublicService = z.infer<typeof publicServiceSchema>;
