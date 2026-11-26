import { z } from 'zod';

/*
 * A US business address, entered as four fields and stored as four columns
 * (addressLine, addressCity, addressState, addressZip) on both Salon and
 * BusinessRequest. Everything that only *shows* an address (the booking page,
 * emails, reminders, calendar events, map links) gets one composed string
 * from `formatAddress`, so only the forms know there are parts.
 */

/** The 50 states plus DC, which has businesses and no state. Labels stay in English: they are proper names on a US address. */
export const US_STATES = [
  { code: 'AL', name: 'Alabama' },
  { code: 'AK', name: 'Alaska' },
  { code: 'AZ', name: 'Arizona' },
  { code: 'AR', name: 'Arkansas' },
  { code: 'CA', name: 'California' },
  { code: 'CO', name: 'Colorado' },
  { code: 'CT', name: 'Connecticut' },
  { code: 'DE', name: 'Delaware' },
  { code: 'DC', name: 'District of Columbia' },
  { code: 'FL', name: 'Florida' },
  { code: 'GA', name: 'Georgia' },
  { code: 'HI', name: 'Hawaii' },
  { code: 'ID', name: 'Idaho' },
  { code: 'IL', name: 'Illinois' },
  { code: 'IN', name: 'Indiana' },
  { code: 'IA', name: 'Iowa' },
  { code: 'KS', name: 'Kansas' },
  { code: 'KY', name: 'Kentucky' },
  { code: 'LA', name: 'Louisiana' },
  { code: 'ME', name: 'Maine' },
  { code: 'MD', name: 'Maryland' },
  { code: 'MA', name: 'Massachusetts' },
  { code: 'MI', name: 'Michigan' },
  { code: 'MN', name: 'Minnesota' },
  { code: 'MS', name: 'Mississippi' },
  { code: 'MO', name: 'Missouri' },
  { code: 'MT', name: 'Montana' },
  { code: 'NE', name: 'Nebraska' },
  { code: 'NV', name: 'Nevada' },
  { code: 'NH', name: 'New Hampshire' },
  { code: 'NJ', name: 'New Jersey' },
  { code: 'NM', name: 'New Mexico' },
  { code: 'NY', name: 'New York' },
  { code: 'NC', name: 'North Carolina' },
  { code: 'ND', name: 'North Dakota' },
  { code: 'OH', name: 'Ohio' },
  { code: 'OK', name: 'Oklahoma' },
  { code: 'OR', name: 'Oregon' },
  { code: 'PA', name: 'Pennsylvania' },
  { code: 'RI', name: 'Rhode Island' },
  { code: 'SC', name: 'South Carolina' },
  { code: 'SD', name: 'South Dakota' },
  { code: 'TN', name: 'Tennessee' },
  { code: 'TX', name: 'Texas' },
  { code: 'UT', name: 'Utah' },
  { code: 'VT', name: 'Vermont' },
  { code: 'VA', name: 'Virginia' },
  { code: 'WA', name: 'Washington' },
  { code: 'WV', name: 'West Virginia' },
  { code: 'WI', name: 'Wisconsin' },
  { code: 'WY', name: 'Wyoming' },
] as const;

export type UsStateCode = (typeof US_STATES)[number]['code'];
const STATE_CODES = US_STATES.map((s) => s.code) as [UsStateCode, ...UsStateCode[]];

export const usStateSchema = z.enum(STATE_CODES, { error: 'Choose a state' });

/** 5 digits, or ZIP+4. */
export const zipCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{5}(-\d{4})?$/, 'Use a 5-digit ZIP code');

/** Every part required: a partial address is no use to someone trying to find the place. */
export const businessAddressSchema = z.object({
  line: z.string().trim().min(1, 'Enter the street address').max(200),
  city: z.string().trim().min(1, 'Enter the city').max(100),
  state: usStateSchema,
  zip: zipCodeSchema,
});
export type BusinessAddress = z.infer<typeof businessAddressSchema>;

/**
 * As stored. Parts can be null: no address at all, or one saved before the
 * fields were split, whose whole text sits in `line`.
 */
export interface StoredAddress {
  line: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
}

/** The columns, as Prisma names them. Spread into a `select`. */
export const ADDRESS_COLUMNS = { addressLine: true, addressCity: true, addressState: true, addressZip: true } as const;

export function storedAddress(row: {
  addressLine: string | null;
  addressCity: string | null;
  addressState: string | null;
  addressZip: string | null;
}): StoredAddress {
  return { line: row.addressLine, city: row.addressCity, state: row.addressState, zip: row.addressZip };
}

/** The columns to write. Null clears the address. */
export function addressColumns(a: BusinessAddress | null) {
  return { addressLine: a?.line ?? null, addressCity: a?.city ?? null, addressState: a?.state ?? null, addressZip: a?.zip ?? null };
}

/**
 * "12 Elm St, Portland, OR 97201": the one-line form every reader shows and
 * every map search takes. Skips missing parts, so an address saved before the
 * split still reads as it was typed; null when there is nothing.
 */
export function formatAddress(a: StoredAddress | BusinessAddress | null | undefined): string | null {
  if (!a) return null;
  const line = a.line?.replace(/\s*\n\s*/g, ', ').trim();
  const region = [a.state, a.zip].filter(Boolean).join(' ');
  const out = [line, a.city?.trim(), region].filter(Boolean).join(', ');
  return out || null;
}
