import { consentAfter, samePhone } from '../customers/customers.service.js';
import { gsmSafe, smsLeads } from './reminders.service.js';

/**
 * The text-message rules the A2P 10DLC filing and the consent wording promise:
 * at most two texts per appointment, only for reminders up to a day out, and
 * consent tied to the number the person typed.
 */
describe('smsLeads', () => {
  it('texts only reminders up to a day out, so the offered 48h stays email-only', () => {
    expect(smsLeads([48, 24, 2])).toEqual([2, 24]);
    expect(smsLeads([48])).toEqual([]);
    expect(smsLeads([24])).toEqual([24]);
  });

  it('never more than two per appointment, keeping the nearest', () => {
    expect(smsLeads([24, 12, 2])).toEqual([2, 12]);
  });
});

describe('samePhone', () => {
  it('ignores formatting and a US leading 1', () => {
    expect(samePhone('(201) 708-5556', '+12017085556')).toBe(true);
    expect(samePhone('201.708.5556', '2017085556')).toBe(true);
    expect(samePhone('(201) 708-5556', '(201) 708-5557')).toBe(false);
    expect(samePhone(null, undefined)).toBe(true);
    expect(samePhone(null, '2017085556')).toBe(false);
  });
});

describe('consentAfter', () => {
  const A = '(201) 555-0100';
  const B = '(201) 555-0199';

  it('records consent for the number that was typed and kept', () => {
    expect(consentAfter(true, A, null, A)).toBeInstanceOf(Date);
    expect(consentAfter(true, '+12015550100', A, A)).toBeInstanceOf(Date);
  });

  it('does not record consent typed for a different number than the record keeps', () => {
    // A guest booking with a known client's email: the record keeps A.
    expect(consentAfter(true, B, A, A)).toBeUndefined();
  });

  it('a tick with no number is consent to nothing', () => {
    expect(consentAfter(true, undefined, A, A)).toBeUndefined();
    expect(consentAfter(true, undefined, null, null)).toBeUndefined();
  });

  it('withdrawal always counts', () => {
    expect(consentAfter(false, B, A, A)).toBeNull();
    expect(consentAfter(false, undefined, null, null)).toBeNull();
  });

  it('a changed number ends the old consent unless it was given for the new one', () => {
    expect(consentAfter(undefined, B, A, B)).toBeNull();
    expect(consentAfter(true, B, A, B)).toBeInstanceOf(Date);
    expect(consentAfter(undefined, undefined, A, A)).toBeUndefined();
  });
});

describe('gsmSafe', () => {
  it('turns typed punctuation into the GSM alphabet, so a name cannot triple the segments', () => {
    expect(gsmSafe('Mia\u2019s Studio \u2014 \u201CCut\u201D\u2026')).toBe('Mia\'s Studio - "Cut"...');
    expect(gsmSafe('2:30 PM')).toBe('2:30 PM');
    expect(gsmSafe('Plain text, untouched.')).toBe('Plain text, untouched.');
  });
});
