import { z } from 'zod';
import { businessAddressSchema, type BusinessAddress } from './address';
import { businessPhoneSchema } from './salon';

/*
 * Asking to become a business account. A site admin reads the request and
 * approves the account (User.businessApprovedAt) or declines it; nothing here
 * creates a business by itself. On approval the details pre-fill the
 * create-business form, so the person does not type them twice.
 */

export const BUSINESS_REQUEST_STATUSES = ['PENDING', 'APPROVED', 'DECLINED'] as const;
export type BusinessRequestStatus = (typeof BUSINESS_REQUEST_STATUSES)[number];

/** All three are required here, unlike on a business's settings, where phone and address are optional. */
export const createBusinessRequestSchema = z.object({
  businessName: z.string().trim().min(1, 'Enter the business name').max(120),
  address: businessAddressSchema,
  phone: businessPhoneSchema.pipe(z.string({ error: 'Enter a phone number' })),
});
export type CreateBusinessRequestInput = z.infer<typeof createBusinessRequestSchema>;

/** What the person who asked sees. */
export interface BusinessRequest {
  id: string;
  status: BusinessRequestStatus;
  businessName: string;
  address: BusinessAddress;
  phone: string;
  createdAt: string;
  decidedAt: string | null;
}

/** What a site admin sees: the request beside the account that made it. */
export interface AdminBusinessRequest extends BusinessRequest {
  user: {
    id: string;
    name: string;
    email: string;
    emailVerified: boolean;
    createdAt: string;
  };
  decidedByName: string | null;
}

export const adminBusinessRequestQuerySchema = z.object({
  status: z.enum(BUSINESS_REQUEST_STATUSES).default('PENDING'),
});
export type AdminBusinessRequestQuery = z.infer<typeof adminBusinessRequestQuerySchema>;
