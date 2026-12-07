import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';

const root = resolve(__dirname, '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const stripSqlComments = (s) => s.replace(/--[^\n]*/g, '');

const MIGRATIONS = [
  '20261207115000_maintenance_schema_foundation',
  '20261207120000_maintenance_enquiry_register',
  '20261207130000_maintenance_po_wo_view',
  '20261207140000_maintenance_core_tables',
  '20261207150000_maintenance_realtime_and_storage',
];
const sql = Object.fromEntries(
  MIGRATIONS.map((m) => [m, stripSqlComments(read(`supabase/migrations/${m}.sql`))]),
);
const allSql = Object.values(sql).join('\n');

/** column names per maintenance.<table> from `create table if not exists maintenance.x ( … );` */
function parseTables(text) {
  const tables = {};
  const re = /create table if not exists maintenance\.([a-z_]+)\s*\(([\s\S]*?)\n\);/gi;
  let m;
  while ((m = re.exec(text))) {
    const cols = [];
    for (const line of m[2].split('\n')) {
      const t = line.trim();
      if (!t || /^(constraint|primary key|unique|check|foreign key)\b/i.test(t)) continue;
      const name = t.match(/^([a-z_][a-z0-9_]*)\s/i)?.[1];
      if (name) cols.push(name.toLowerCase());
    }
    tables[m[1]] = new Set(cols);
  }
  return tables;
}
const TABLES = parseTables(allSql);

function listFiles(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? listFiles(p) : /\.(jsx?|tsx?)$/.test(f) ? [p] : [];
  });
}

/** Text of an object literal starting at `{` (brace matched, strings skipped). */
function objectAt(src, start) {
  let depth = 0;
  let q = null;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '\\') i++;
      else if (c === q) q = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') q = c;
    else if (c === '{' || c === '[' || c === '(') depth++;
    else if (c === '}' || c === ']' || c === ')') {
      depth--;
      if (depth === 0) return src.slice(start + 1, i);
    }
  }
  return '';
}

/** Top-level `key:` names of an object literal body (spreads skipped). */
function topLevelKeys(body) {
  const keys = [];
  let depth = 0;
  let q = null;
  let token = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (q) {
      if (c === '\\') i++;
      else if (c === q) q = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { q = c; continue; }
    if ('{[('.includes(c)) depth++;
    else if ('}])'.includes(c)) depth--;
    else if (depth === 0 && c === ',') token = '';
    else if (depth === 0 && c === ':') {
      const k = token.trim().match(/^([a-z_][a-z0-9_]*)$/i)?.[1];
      if (k) keys.push(k);
      token = '';
      continue;
    }
    if (depth === 0) token += c;
  }
  return keys;
}

/** Every maintenanceTable('x') chain in the Maintenance pages with the columns it uses. */
function collectUsages() {
  const files = [
    ...listFiles(join(root, 'src/pages/maintenance')).filter((f) => !/enquiryRegister/.test(f)),
    join(root, 'src/lib/maintenanceReports.js'),
  ];
  const usages = [];
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    const re = /maintenanceTable\((?:'([a-z_]+)'|(ENQUIRY_DOCUMENTS_TABLE))\)/g;
    let m;
    while ((m = re.exec(src))) {
      const table = m[1] || 'enquiry_documents';
      const rest = src.slice(m.index + m[0].length);
      const end = rest.search(/;\s*\n|maintenanceTable\(/);
      const chain = end >= 0 ? rest.slice(0, end) : rest;
      const cols = new Set();
      for (const f of chain.matchAll(/\.(?:eq|neq|in|like|ilike|gte|lte|gt|lt|order|not|is)\(\s*['"]([a-z_]+)['"]/g)) cols.add(f[1]);
      for (const s of chain.matchAll(/\.select\(\s*(['"`])([\s\S]*?)\1/g)) {
        // top-level column list only; embedded resources `alias:fk ( … )` are checked by FK below
        let depth = 0;
        let flat = '';
        for (const ch of s[2]) {
          if (ch === '(') depth++;
          else if (ch === ')') depth--;
          else if (depth === 0) flat += ch;
        }
        for (const part of flat.split(',')) {
          const p = part.trim();
          if (!p || p === '*' || p.includes(':')) continue;
          if (/^[a-z_]+$/.test(p)) cols.add(p);
        }
        // top-level embeds `alias:fk_column (` use a column of this table (nested ones belong to the embed)
        let d = 0;
        for (const e of s[2].matchAll(/[a-z_]+:([a-z_]+)\s*\(|\(|\)/g)) {
          if (e[1]) { if (d === 0) cols.add(e[1]); d++; } else if (e[0] === ')') d--;
        }
      }
      for (const w of chain.matchAll(/\.(insert|update|upsert)\(\s*\[?\s*\{/g)) {
        const at = chain.indexOf('{', w.index);
        for (const k of topLevelKeys(objectAt(chain, at))) cols.add(k);
      }
      usages.push({ file: file.slice(root.length + 1), table, cols });
    }
  }
  return usages;
}

describe('Maintenance schema migrations', () => {
  it('all five migrations and their rollbacks exist, in execution order', () => {
    const files = readdirSync(join(root, 'supabase/migrations')).filter((f) => f.startsWith('20261207') && f.includes('maintenance'));
    expect(files.map((f) => f.replace(/\.sql$/, ''))).toEqual(MIGRATIONS);
    for (const m of MIGRATIONS) {
      expect(existsSync(join(root, `supabase/rollbacks/${m}_down.sql`))).toBe(true);
    }
  });

  it('never writes to, alters or drops Billing, mm_oc_*, Finance, Projects or Marketing objects', () => {
    const forbidden = /\b(insert\s+into|update|delete\s+from|truncate|alter\s+table|drop\s+(table|view|function)|create\s+(index|trigger)[^;]*\bon)\s+(only\s+)?(if\s+exists\s+)?(billing|finance|projects)\.|\bmm_oc_|\bpublic\.(marketing_|projects_|finance_)/i;
    for (const [name, text] of Object.entries(sql)) {
      expect(text, name).not.toMatch(forbidden);
    }
  });

  it('never drops tables or deletes data in a forward migration (function bodies excluded)', () => {
    // $$ … $$ bodies are runtime business logic (e.g. an approved deletion request), not migration steps
    const statements = allSql.replace(/\$\$[\s\S]*?\$\$/g, '$$ $$');
    expect(statements).not.toMatch(/\bdrop\s+table\b|\btruncate\b|\bdelete\s+from\b/i);
  });

  it('grants nothing to anon or public', () => {
    expect(allSql).not.toMatch(/\bgrant\b[^;]*\bto\b[^;]*\b(anon|public)\b/i);
  });

  it('every Maintenance object is schema-qualified in maintenance (no new public.maintenance_* objects)', () => {
    expect(allSql).not.toMatch(/create\s+(table|or\s+replace\s+function|view|or\s+replace\s+view)\s+(if\s+not\s+exists\s+)?public\./i);
    // The only mention of the old public names is the block that adopts an earlier draft.
    const register = sql['20261207120000_maintenance_enquiry_register'];
    const adopt = register.match(/do \$\$\s*declare\s*v_map text\[\][\s\S]*?end \$\$;/)[0];
    expect(register.replace(adopt, '')).not.toMatch(/public\.maintenance_enq_|'maintenance_enq_/);
  });

  it('adopts an applied earlier Enquiry Register draft by moving its tables (rows kept, nothing deleted)', () => {
    const register = sql['20261207120000_maintenance_enquiry_register'];
    const adopt = register.match(/do \$\$\s*declare\s*v_map text\[\][\s\S]*?end \$\$;/)[0];
    expect(adopt).toMatch(/alter table public\.%I set schema maintenance/);
    expect(adopt).toMatch(/alter table maintenance\.%I rename to %I/);
    expect(adopt).toMatch(/raise exception 'Both public\.% and maintenance\.% exist/);
    expect(adopt).not.toMatch(/drop table|truncate|delete from|insert into/i);
    for (const t of ['records', 'field_definitions', 'dropdown_kinds', 'dropdown_options', 'change_history', 'deletion_requests', 'drafts']) {
      expect(adopt).toContain(`'maintenance_enq_${t}'`);
    }
  });

  it('the core migration stops when a legacy public.maintenance_* table holds rows', () => {
    expect(sql['20261207140000_maintenance_core_tables']).toMatch(/raise exception 'Stopped: legacy Maintenance tables contain data/);
  });

  it('creates the 15 core tables and the 7 Enquiry Register tables', () => {
    const core = ['clients', 'enquiries', 'enquiry_documents', 'quotations', 'quotation_items', 'quotation_revisions',
      'costing_sheets', 'follow_ups', 'contracts', 'notifications', 'mail_templates', 'gst_documents',
      'expo_seminars', 'expo_visitors', 'site_visits'];
    const register = ['enquiry_register', 'enquiry_register_field_definitions', 'enquiry_register_dropdown_kinds',
      'enquiry_register_dropdown_options', 'enquiry_register_change_history', 'enquiry_register_deletion_requests',
      'enquiry_register_drafts'];
    expect(Object.keys(TABLES).sort()).toEqual([...core, ...register].sort());
    // RLS, policies, grants and the audit trigger are applied to every core table by one loop
    const loops = [...sql['20261207140000_maintenance_core_tables'].matchAll(/foreach t in array array\[([\s\S]*?)\]\s*loop/gi)];
    const loop = loops.at(-1)[1];
    expect(loop.match(/'([a-z_]+)'/g).map((s) => s.slice(1, -1)).sort()).toEqual([...core].sort());
  });

  it('rollbacks refuse to drop tables that hold data', () => {
    for (const m of ['20261207120000_maintenance_enquiry_register', '20261207140000_maintenance_core_tables']) {
      expect(read(`supabase/rollbacks/${m}_down.sql`)).toMatch(/Rollback stopped/);
    }
  });
});

describe('Maintenance pages use only columns the migrations create', () => {
  const usages = collectUsages();

  it('finds the Maintenance queries', () => {
    expect(usages.length).toBeGreaterThan(150);
  });

  it('every maintenanceTable() name is a migrated table', () => {
    const unknown = usages.filter((u) => !TABLES[u.table]).map((u) => `${u.file}: ${u.table}`);
    expect(unknown).toEqual([]);
  });

  it('every selected / filtered / ordered / written column exists', () => {
    const missing = [];
    for (const u of usages) {
      const cols = TABLES[u.table];
      if (!cols) continue;
      for (const c of u.cols) if (!cols.has(c)) missing.push(`${u.file}: ${u.table}.${c}`);
    }
    expect([...new Set(missing)]).toEqual([]);
  });

  it('no Maintenance page queries the legacy public.maintenance_* tables any more', () => {
    for (const u of listFiles(join(root, 'src/pages/maintenance'))) {
      expect(readFileSync(u, 'utf8'), u).not.toMatch(/\.from\(\s*['"]maintenance_/);
    }
  });
});
