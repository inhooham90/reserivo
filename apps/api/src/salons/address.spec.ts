import { businessAddressSchema, formatAddress, US_STATES } from '@reserivo/shared';
import { describe, expect, it } from 'vitest';

describe('business address', () => {
  it('prints the four parts on one line', () => {
    expect(formatAddress({ line: '12 Elm St', city: 'Portland', state: 'OR', zip: '97201' })).toBe('12 Elm St, Portland, OR 97201');
  });

  it('still prints an address saved before the split, whole text in the street line', () => {
    expect(formatAddress({ line: '12 Main St\nSpringfield, IL 62701', city: null, state: null, zip: null })).toBe(
      '12 Main St, Springfield, IL 62701',
    );
  });

  it('is null when there is nothing', () => {
    expect(formatAddress({ line: null, city: null, state: null, zip: null })).toBeNull();
    expect(formatAddress(null)).toBeNull();
  });

  it('lists the 50 states and DC, once each', () => {
    const codes = US_STATES.map((s) => s.code);
    expect(codes).toHaveLength(51);
    expect(new Set(codes).size).toBe(51);
  });

  it('wants every part, a known state and a ZIP or ZIP+4', () => {
    const ok = { line: '1 A St', city: 'Austin', state: 'TX', zip: '78701' };
    expect(businessAddressSchema.safeParse(ok).success).toBe(true);
    expect(businessAddressSchema.safeParse({ ...ok, zip: '78701-1234' }).success).toBe(true);
    expect(businessAddressSchema.safeParse({ ...ok, zip: '7870' }).success).toBe(false);
    expect(businessAddressSchema.safeParse({ ...ok, state: 'Texas' }).success).toBe(false);
    expect(businessAddressSchema.safeParse({ ...ok, city: ' ' }).success).toBe(false);
  });
});
