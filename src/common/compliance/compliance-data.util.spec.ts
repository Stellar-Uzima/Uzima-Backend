import {
  maskSensitiveId,
  isPastRetention,
  toMaskedComplianceView,
  ComplianceRecord,
} from './compliance-data.util';

describe('maskSensitiveId', () => {
  it('masks all but the last 4 characters of a normal identifier', () => {
    expect(maskSensitiveId('123456789')).toBe('*****6789');
  });

  it('returns **** for an identifier that is 4 characters or fewer', () => {
    expect(maskSensitiveId('AB3')).toBe('****');
  });

  it('returns **** for an empty string', () => {
    expect(maskSensitiveId('')).toBe('****');
  });
});

describe('isPastRetention', () => {
  it('returns true when the retention window has passed', () => {
    // 10 years ago — well past any retention period
    const tenYearsAgo = new Date(Date.now() - 10 * 365 * 24 * 60 * 60 * 1000);
    expect(isPastRetention(tenYearsAgo, 1)).toBe(true);
  });

  it('returns false when the retention window has not yet passed', () => {
    // Recorded today, 7-year retention — nowhere near expiry
    const today = new Date();
    expect(isPastRetention(today, 2555)).toBe(false);
  });

  it('returns false exactly at the retention boundary (cutoff is in the future by 1 ms)', () => {
    // cutoff = now + 1 ms, so Date.now() is not yet past it
    const recordedAt = new Date(Date.now() + 1);
    expect(isPastRetention(recordedAt, 0)).toBe(false);
  });
});

describe('toMaskedComplianceView', () => {
  it('masks taxId and preserves other fields', () => {
    const record: ComplianceRecord = {
      taxId: 'TAX-987654321',
      reportedAmount: 10000,
      jurisdiction: 'US',
    };

    const view = toMaskedComplianceView(record);

    expect(view.taxId).toBe('*********4321');
    expect(view.reportedAmount).toBe(10000);
    expect(view.jurisdiction).toBe('US');
  });

  it('leaves taxId as undefined when the record has no taxId', () => {
    const record: ComplianceRecord = {
      reportedAmount: 500,
      jurisdiction: 'EU',
    };

    const view = toMaskedComplianceView(record);

    expect(view.taxId).toBeUndefined();
    expect(view.reportedAmount).toBe(500);
    expect(view.jurisdiction).toBe('EU');
  });
});
