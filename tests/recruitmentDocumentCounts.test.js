import { describe, expect, it } from 'vitest';
import { summarizeDocuments } from '../src/pages/adminOperations/recruitment/recruitmentService.js';

const row = (id, status, required = true) => ({ id, status, required, docLabel: id });

describe('summarizeDocuments', () => {
  it('counts every checklist row once and keeps status buckets consistent with the list', () => {
    const docs = [
      row('a', 'verified', true),
      row('b', 'verified', true),
      row('c', 'pending', true),
      row('d', 'submitted', true),
      row('e', 'under_review', true),
      row('f', 'rejected', false),
      row('g', 'pending', false),
      row('a', 'verified', true), // duplicate id must not inflate totals
    ];
    const s = summarizeDocuments(docs);
    expect(s.total).toBe(7);
    expect(s.verified).toBe(2);
    expect(s.pending).toBe(2);
    expect(s.submitted).toBe(1);
    expect(s.underReview).toBe(1);
    expect(s.rejected).toBe(1);
    expect(s.toReview).toBe(2);
    expect(s.requiredTotal).toBe(5);
    expect(s.requiredVerified).toBe(2);
    expect(s.requiredComplete).toBe(false);
    expect(s.docs).toHaveLength(7);
  });

  it('marks mandatory checklist complete when every required row is verified', () => {
    const s = summarizeDocuments([
      row('a', 'verified', true),
      row('b', 'verified', true),
      row('c', 'pending', false),
    ]);
    expect(s.total).toBe(3);
    expect(s.verified).toBe(2);
    expect(s.requiredTotal).toBe(2);
    expect(s.requiredVerified).toBe(2);
    expect(s.requiredComplete).toBe(true);
  });
});
