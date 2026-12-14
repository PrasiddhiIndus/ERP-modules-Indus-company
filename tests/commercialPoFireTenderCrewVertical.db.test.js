/**
 * Fire Tender with Crew must use the existing Fire Tender billing line for access checks.
 * Runs the real normalize migration and its rollback on PGlite. Does not touch a live database.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATION = readFileSync(
  `${ROOT}/supabase/migrations/20261214230000_billing_fire_tender_with_crew_vertical.sql`,
  'utf8'
);
const ROLLBACK = readFileSync(
  `${ROOT}/supabase/rollbacks/20261214230000_billing_fire_tender_with_crew_vertical_down.sql`,
  'utf8'
);

const PREVIOUS_FUNCTION = `
CREATE SCHEMA billing;
CREATE FUNCTION billing.normalize_vertical_code(p_raw text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  raw text;
  cleaned text;
BEGIN
  raw := lower(btrim(COALESCE(p_raw, '')));
  IF raw = '' THEN RETURN NULL; END IF;
  cleaned := regexp_replace(raw, '\\s+', '_', 'g');
  cleaned := regexp_replace(cleaned, '[^a-z0-9_]', '', 'g');
  IF cleaned IN ('bill', 'manp', 'manpower', 'mp') THEN RETURN 'manpower'; END IF;
  IF cleaned IN ('train', 'trng', 'training') THEN RETURN 'training'; END IF;
  IF cleaned IN ('fire_tender', 'firetender', 'ft') THEN RETURN 'fire_tender'; END IF;
  RETURN cleaned;
END;
$$;
`;

async function code(db, raw) {
  const { rows } = await db.query('SELECT billing.normalize_vertical_code($1) AS code', [raw]);
  return rows[0].code;
}

describe('Fire Tender with Crew billing vertical', () => {
  it('maps the new line onto Fire Tender and leaves the other lines unchanged', async () => {
    const db = new PGlite();
    await db.exec(PREVIOUS_FUNCTION);
    expect(await code(db, 'Fire Tender with Crew')).toBe('fire_tender_with_crew');
    expect(await code(db, 'Fire Tender')).toBe('fire_tender');

    await db.exec(MIGRATION);
    expect(await code(db, 'Fire Tender with Crew')).toBe('fire_tender');
    expect(await code(db, 'FireTenderWithCrew')).toBe('fire_tender');
    expect(await code(db, 'FT with Crew')).toBe('fire_tender');
    expect(await code(db, 'Fire Tender')).toBe('fire_tender');
    expect(await code(db, 'MANP')).toBe('manpower');
    expect(await code(db, 'Training')).toBe('training');

    await db.exec(MIGRATION);
    expect(await code(db, 'Fire Tender with Crew')).toBe('fire_tender');

    await db.exec(ROLLBACK);
    expect(await code(db, 'Fire Tender with Crew')).toBe('fire_tender_with_crew');
    expect(await code(db, 'Fire Tender')).toBe('fire_tender');
    await db.close();
  });
});
