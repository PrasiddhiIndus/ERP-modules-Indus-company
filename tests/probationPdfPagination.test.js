import { describe, it, expect, vi } from 'vitest';

vi.mock('../src/lib/captureLightTheme', () => ({ forceLightThemeOnClone: () => {} }));

import { packPageEnds } from '../src/pages/adminOperations/probationReviews/exportProbationPdf.js';

const atom = (top, bottom, keepWithNext = false) => ({ top, bottom, keepWithNext });

describe('probation PDF page packing', () => {
  it('uses a single page when content fits', () => {
    expect(packPageEnds([atom(0, 100), atom(110, 400)], 500, 1000)).toEqual([500]);
  });

  it('breaks at the latest row that fits instead of leaving a gap', () => {
    const rows = [atom(10, 300), atom(300, 600), atom(600, 900), atom(900, 1200), atom(1200, 1500)];
    // Page = 1000: rows 1–3 fit (end 900); row 4 crosses 1000 → break at its top (900).
    expect(packPageEnds(rows, 1500, 1000)).toEqual([900, 1500]);
  });

  it('never cuts through an atom that spans a candidate break', () => {
    // Signature cards side by side, one taller; break must not fall inside the tall one.
    const atoms = [atom(10, 500), atom(600, 980), atom(600, 1100), atom(1100, 1300)];
    expect(packPageEnds(atoms, 1300, 1000)).toEqual([600, 1300]);
  });

  it('keeps a heading on the same page as the block that follows it', () => {
    const atoms = [atom(10, 880), atom(890, 930, true), atom(940, 1200), atom(1200, 1400)];
    // Breaking at 940 would orphan the heading at 890 → break before the heading.
    expect(packPageEnds(atoms, 1400, 1000)).toEqual([890, 1400]);
  });

  it('hard-cuts only an atom taller than a whole page', () => {
    expect(packPageEnds([atom(0, 2500)], 2500, 1000)).toEqual([1000, 2000, 2500]);
  });

  it('does not create a trailing page for content that fits exactly', () => {
    expect(packPageEnds([atom(0, 1000)], 1000, 1000)).toEqual([1000]);
  });
});
