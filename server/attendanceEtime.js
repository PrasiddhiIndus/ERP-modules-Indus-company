/**
 * eTimeOffice attendance fetch, normalization, overlap sync → erp_attendance_punches.
 */
import https from 'node:https';
import { URL } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import {
  ATTENDANCE_PUNCH_TABLE,
  ATTENDANCE_UPSERT_CHUNK,
  computeSyncDateRange,
  dedupeApiPunchRecords,
  dedupePunchDbRows,
  isoDateToEtimeDateTime,
  isoDateToEtimeSlash,
  mapApiPunchToDbRow,
  normalizeAttendanceEmpCode,
  normalizeDbDate,
  normalizeDbTime,
  splitIsoDateRange,
} from '../shared/attendancePunchSync.mjs';

const etimeHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 8 });

export class HttpError extends Error {
  constructor(status, message, details = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = Number(status) || 500;
    this.details = details;
  }
}

export function etimeCfg(getRequiredEnv) {
  const timeoutMs = Number(process.env.ETIME_TIMEOUT_MS || 60000);
  const punchEndpoint = String(process.env.ETIME_PUNCH_ENDPOINT || 'DownloadInOutPunchData')
    .trim()
    .replace(/^\/+|\/+$/g, '');
  const mergeEndpoints = String(process.env.ETIME_MERGE_PUNCH_ENDPOINTS || 'true').toLowerCase() !== 'false';
  return {
    baseUrl: (process.env.ETIME_BASE_URL || 'https://api.etimeoffice.com/api').trim(),
    authCredentials: getRequiredEnv('ETIME_AUTH_CREDENTIALS'),
    punchEndpoint: punchEndpoint || 'DownloadInOutPunchData',
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 60000,
    mergeEndpoints,
    maxDaysPerRequest: Math.max(1, Number(process.env.ETIME_MAX_DAYS_PER_REQUEST || 7)),
    overlapHours: Math.max(0, Number(process.env.ETIME_SYNC_OVERLAP_HOURS || 24)),
    lookbackDays: Math.max(1, Number(process.env.ETIME_SYNC_LOOKBACK_DAYS || 14)),
    syncTimezone: String(process.env.ETIME_SYNC_TIMEZONE || 'Asia/Kolkata').trim() || 'Asia/Kolkata',
  };
}

/** eTimeOffice expects DD/MM/YYYY_HH:mm (e.g. 29/05/2026_00:00). */
export function normalizeEtimeDate(value, endOfDay = false) {
  const raw = String(value || '').trim();
  if (!raw) {
    throw new HttpError(400, endOfDay ? 'toDate is required.' : 'fromDate is required.');
  }

  const withTime = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})[ _](\d{2}):(\d{2})/);
  if (withTime) {
    const [, dd, mm, yyyy, hh, min] = withTime;
    return `${dd}/${mm}/${yyyy}_${hh}:${min}`;
  }

  const slash = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (slash) {
    const [, dd, mm, yyyy] = slash;
    return `${dd}/${mm}/${yyyy}_${endOfDay ? '23:59' : '00:00'}`;
  }

  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
  if (iso) {
    const [, yyyy, mm, dd, hh, min] = iso;
    if (hh != null && min != null) return `${dd}/${mm}/${yyyy}_${hh}:${min}`;
    return `${dd}/${mm}/${yyyy}_${endOfDay ? '23:59' : '00:00'}`;
  }

  throw new HttpError(400, `Invalid ${endOfDay ? 'toDate' : 'fromDate'} format. Use YYYY-MM-DD or DD/MM/YYYY.`);
}

export function formatEtimeNetworkError(err) {
  const code = err?.cause?.code || err?.code || '';
  if (err?.name === 'AbortError' || code === 'ETIME_ABORT') {
    return 'eTimeOffice request timed out. Try a shorter date range or increase ETIME_TIMEOUT_MS.';
  }
  if (
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'ENOTFOUND' ||
    code === 'ECONNREFUSED' ||
    code === 'UND_ERR_CONNECT_TIMEOUT' ||
    code === 'ETIME_CONNECT_TIMEOUT'
  ) {
    return [
      `Cannot reach eTimeOffice API (${code || 'network error'}).`,
      'Check internet access, firewall, and VPN.',
      'Confirm ETIME_BASE_URL in .env.server (default https://api.etimeoffice.com/api).',
      'If this works on another PC, this machine or network may be blocking outbound HTTPS to api.etimeoffice.com.',
    ].join(' ');
  }
  return `eTimeOffice network error: ${err?.message || String(err)}`;
}

function isTransientEtimeNetworkError(err) {
  const code = err?.cause?.code || err?.code || '';
  // Do not retry AbortError / full ETIME_TIMEOUT_MS aborts — that would multiply wait time.
  if (err?.name === 'AbortError' || code === 'ETIME_ABORT') return false;
  return (
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'ECONNREFUSED' ||
    code === 'UND_ERR_CONNECT_TIMEOUT' ||
    code === 'ETIME_CONNECT_TIMEOUT' ||
    /fetch failed|Connect Timeout/i.test(String(err?.message || ''))
  );
}

/**
 * HTTPS GET for eTimeOffice. Avoids Node undici fetch's default 10s connect timeout,
 * which fails often when api.etimeoffice.com (Cloudflare) is slow to accept TCP.
 */
function httpsGetEtime(urlString, { headers, timeoutMs, signal }) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString);
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const succeed = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    const req = https.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || 443,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers,
        agent: etimeHttpsAgent,
        // Prefer IPv4 — dual-stack can hang past undici's old 10s connect timeout.
        family: 4,
        servername: url.hostname,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          const status = Number(res.statusCode) || 0;
          succeed({
            ok: status >= 200 && status < 300,
            status,
            text: async () => text,
          });
        });
        res.on('error', fail);
      }
    );

    const onAbort = () => {
      const err = new Error('eTimeOffice request aborted');
      err.name = 'AbortError';
      err.code = 'ETIME_ABORT';
      req.destroy(err);
      fail(err);
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    req.on('timeout', () => {
      const err = new Error('eTimeOffice connect/request timed out');
      err.code = 'ETIME_CONNECT_TIMEOUT';
      req.destroy(err);
      fail(err);
    });
    req.on('error', fail);
    req.end();
  });
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function pickField(row, keys) {
  if (!row || typeof row !== 'object') return '';
  for (const key of keys) {
    const entry = Object.entries(row).find(([k]) => k.toLowerCase() === key.toLowerCase());
    if (entry && entry[1] != null && String(entry[1]).trim() !== '') return entry[1];
  }
  return '';
}

function splitPunchDateTime(value) {
  const text = String(value || '').trim().replace('T', ' ').replace('_', ' ');
  if (!text) return { date: '', time: '' };
  const [date = '', time = ''] = text.split(/\s+/);
  return { date, time: time ? time.slice(0, 8) : '' };
}

function isValidEtimePunchTime(value) {
  const text = String(value || '').trim();
  if (!/^\d{1,2}:\d{2}(?::\d{2})?$/.test(text)) return false;
  return true;
}

function normalizeEtimePunchDate(value) {
  const iso = normalizeDbDate(value);
  if (iso) {
    const [, yyyy, mm, dd] = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/) || [];
    if (yyyy) return `${dd}/${mm}/${yyyy}`;
  }
  const raw = String(value || '').trim();
  const slash = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (slash) return `${slash[1]}/${slash[2]}/${slash[3]}`;
  return raw.split(/\s+/)[0] || '';
}

function normalizeDirection(value) {
  const v = String(value || '').trim().toLowerCase();
  if (['in', 'i', '1', 'punch in', 'punchin'].includes(v)) return 'IN';
  if (['out', 'o', '0', 'punch out', 'punchout'].includes(v)) return 'OUT';
  return String(value || '').trim().toUpperCase();
}

function buildPunchRecord({ empCode, employeeName, punchDate, punchTime, deviceName, direction, status, sourcePayload, index, suffix }) {
  const timeStr = String(punchTime || '').trim();
  const timeShort = timeStr.slice(0, 8);
  return {
    id: `${empCode}-${punchDate}-${timeShort}-${suffix}-${index}`,
    empCode,
    employeeName,
    punchDate,
    punchTime: timeShort,
    deviceName: deviceName || 'eTimeOffice',
    direction: direction || '',
    status: status || '',
    sourcePayload,
    punchSlot: suffix === 'in' || suffix === 'out' ? suffix : '',
  };
}

/** HTTP 200 responses can still carry a .NET parse error and zero punches. */
export function etimeProviderBodyError(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return '';
  const msg = String(data.Msg || data.Message || data.message || '').trim();
  const errFlag = data.Error === true || String(data.Error).toLowerCase() === 'true';
  if (errFlag) return msg || 'eTimeOffice returned an error.';
  if (/FormatException|not recognized as a valid DateTime|Exception/i.test(msg)) return msg;
  return '';
}

/**
 * DownloadInOutPunchData only accepts dd/MM/yyyy.
 * Punch download endpoints accept dd/MM/yyyy_HH:mm.
 */
export function etimeDatesForEndpoint(endpoint, fromValue, toValue) {
  const fromIso = normalizeDbDate(fromValue);
  const toIso = normalizeDbDate(toValue);
  if (!fromIso || !toIso) {
    throw new HttpError(400, 'From and to dates are required.');
  }
  if (/downloadinoutpunchdata/i.test(String(endpoint || ''))) {
    return {
      fromDate: isoDateToEtimeSlash(fromIso),
      toDate: isoDateToEtimeSlash(toIso),
    };
  }
  return {
    fromDate: isoDateToEtimeDateTime(fromIso, false),
    toDate: isoDateToEtimeDateTime(toIso, true),
  };
}

export function extractEtimeRows(data) {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== 'object') return [];

  const nested = [];
  for (const key of ['PunchData', 'punchData', 'InOutPunchData', 'inOutPunchData', 'Data', 'data', 'Result', 'result']) {
    const val = data[key];
    if (Array.isArray(val)) return val;
    if (val && typeof val === 'object' && Array.isArray(val.Table)) nested.push(...val.Table);
    if (val && typeof val === 'object' && Array.isArray(val.table)) nested.push(...val.table);
  }
  if (nested.length) return nested;
  return [];
}

/**
 * Expand one API row into 0..n punch records (in/out pairs + granular punches).
 */
export function normalizeEtimePunchRows(data) {
  return extractEtimeRows(data).flatMap((row, index) => {
    const punchDateTime = pickField(row, ['PunchDateTime', 'LogDateTime', 'PunchDate', 'Date', 'AttendanceDate']);
    const split = splitPunchDateTime(punchDateTime);
    const empCode = normalizeAttendanceEmpCode(
      pickField(row, ['Empcode', 'EmpCode', 'EmployeeCode', 'EmployeeID', 'EmpId'])
    );
    const employeeName = String(pickField(row, ['Name', 'EmployeeName', 'EmpName']) || '').trim();
    const punchDate = normalizeEtimePunchDate(split.date || pickField(row, ['DateString', 'PunchDate', 'Date', 'AttendanceDate']));
    const inTime = pickField(row, ['INTime', 'InTime', 'InTimeOnly']);
    const outTime = pickField(row, ['OUTTime', 'OutTime', 'OutTimeOnly']);
    const sourceStatus = String(pickField(row, ['Status', 'AttendanceStatus', 'VerifyMode']) || '').trim();
    const deviceName = String(
      pickField(row, ['MachineNo', 'MachineName', 'DeviceName', 'Device', 'Location']) || 'eTimeOffice'
    ).trim();

    const punches = [];
    // Dedupe by emp+date+time only — InOut rows often repeat INTime/OUTTime as PunchDateTime.
    const seenTimes = new Set();

    const pushUnique = (punch) => {
      if (!punch?.empCode || !punch?.punchDate || !punch?.punchTime) return;
      const key = `${punch.empCode}|${normalizeDbDate(punch.punchDate)}|${normalizeDbTime(punch.punchTime)}`;
      if (seenTimes.has(key)) return;
      seenTimes.add(key);
      punches.push(punch);
    };

    if (empCode && punchDate && isValidEtimePunchTime(inTime)) {
      pushUnique(
        buildPunchRecord({
          empCode,
          employeeName,
          punchDate,
          punchTime: inTime,
          deviceName,
          direction: 'IN',
          status: sourceStatus,
          sourcePayload: row,
          index,
          suffix: 'in',
        })
      );
    }
    if (empCode && punchDate && isValidEtimePunchTime(outTime)) {
      pushUnique(
        buildPunchRecord({
          empCode,
          employeeName,
          punchDate,
          punchTime: outTime,
          deviceName,
          direction: 'OUT',
          status: sourceStatus,
          sourcePayload: row,
          index,
          suffix: 'out',
        })
      );
    }

    const granularTime = String(
      pickField(row, ['PunchTimeOnly', 'Time', 'AttendanceTime', 'PunchTime']) || split.time
    ).trim();
    if (empCode && punchDate && isValidEtimePunchTime(granularTime)) {
      pushUnique(
        buildPunchRecord({
          empCode,
          employeeName,
          punchDate,
          punchTime: granularTime,
          deviceName,
          direction: normalizeDirection(pickField(row, ['InOut', 'Direction', 'PunchDirection', 'IOType'])),
          status: sourceStatus,
          sourcePayload: row,
          index,
          suffix: 'granular',
        })
      );
    }

    if (punches.length) return punches;

    if (!empCode || !punchDate || !granularTime) return [];
    return [
      buildPunchRecord({
        empCode,
        employeeName,
        punchDate,
        punchTime: granularTime,
        deviceName,
        direction: normalizeDirection(pickField(row, ['InOut', 'Direction', 'PunchDirection', 'IOType'])),
        status: sourceStatus,
        sourcePayload: row,
        index,
        suffix: 'fallback',
      }),
    ];
  });
}

export function uniqueEtimePunchEndpoints(primary) {
  // Default on: per-punch rows keep calendar days correct; InOut summaries often
  // attach the next morning as yesterday's OUT.
  const granularFirst = String(process.env.ETIME_PREFER_GRANULAR_PUNCHES || 'true').toLowerCase() !== 'false';
  const list = [primary, 'DownloadPunchData', 'DownloadInOutPunchData'].filter(Boolean);
  const unique = Array.from(new Set(list));
  if (granularFirst) {
    unique.sort((a, b) => {
      const score = (e) => (e === 'DownloadPunchData' ? 0 : e === 'DownloadInOutPunchData' ? 1 : 2);
      return score(a) - score(b);
    });
  }
  return unique;
}

export function buildEtimePunchUrl(baseUrl, endpoint, empCode, fromDate, toDate) {
  const url = new URL(`${baseUrl.replace(/\/+$/, '')}/${endpoint}`);
  url.searchParams.set('Empcode', empCode);
  url.searchParams.set('FromDate', fromDate);
  url.searchParams.set('ToDate', toDate);
  return url;
}

function parseEtimeProviderText(text) {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return { raw: text };
  }
}

export async function requestEtimePunchEndpoint(c, endpoint, empCode, fromDate, toDate) {
  const url = buildEtimePunchUrl(c.baseUrl, endpoint, empCode, fromDate, toDate);
  const headers = {
    Authorization: `Basic ${Buffer.from(c.authCredentials).toString('base64')}`,
    accept: 'application/json',
  };
  const maxAttempts = Math.max(1, Number(process.env.ETIME_FETCH_RETRIES || 3));
  let lastErr = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), c.timeoutMs);
    try {
      const providerRes = await httpsGetEtime(url.toString(), {
        headers,
        timeoutMs: c.timeoutMs,
        signal: controller.signal,
      });
      const text = await providerRes.text();
      return {
        endpoint,
        providerRes,
        providerData: parseEtimeProviderText(text),
      };
    } catch (err) {
      if (err instanceof HttpError) throw err;
      lastErr = err;
      const retryable = isTransientEtimeNetworkError(err) && attempt < maxAttempts;
      if (retryable) {
        // eslint-disable-next-line no-console
        console.warn(
          `[attendance/etime] ${endpoint} attempt ${attempt}/${maxAttempts} failed (${err?.code || err?.name}): ${err?.message}; retrying…`
        );
        await sleep(1000 * attempt);
        continue;
      }
      throw new HttpError(502, formatEtimeNetworkError(err), { endpoint, url: url.toString() });
    } finally {
      clearTimeout(timeout);
    }
  }

  throw new HttpError(502, formatEtimeNetworkError(lastErr), { endpoint, url: url.toString() });
}

export async function fetchEtimePunchData(c, empCode, fromDate, toDate) {
  let lastNotFound = null;
  for (const endpoint of uniqueEtimePunchEndpoints(c.punchEndpoint)) {
    const result = await requestEtimePunchEndpoint(c, endpoint, empCode, fromDate, toDate);
    if (result.providerRes.ok || ![404, 405].includes(result.providerRes.status)) return result;
    lastNotFound = result;
  }
  return lastNotFound;
}

/** Merge punches from all successful endpoints (dedupe by normalized punch_key later). */
export async function fetchEtimePunchDataMerged(c, empCode, fromValue, toValue) {
  const endpoints = uniqueEtimePunchEndpoints(c.punchEndpoint);
  const records = [];
  const endpointsUsed = [];
  let lastError = null;
  let lastBodyError = '';

  for (const endpoint of endpoints) {
    const { fromDate, toDate } = etimeDatesForEndpoint(endpoint, fromValue, toValue);
    const result = await requestEtimePunchEndpoint(c, endpoint, empCode, fromDate, toDate);
    const bodyError = etimeProviderBodyError(result.providerData);
    if (!result.providerRes.ok || bodyError) {
      if (bodyError) lastBodyError = bodyError;
      if ([404, 405].includes(result.providerRes.status) || bodyError) continue;
      lastError = result;
      if (!c.mergeEndpoints) return { ...result, records: [], endpointsUsed };
      continue;
    }
    endpointsUsed.push(endpoint);
    records.push(...normalizeEtimePunchRows(result.providerData));
    if (!c.mergeEndpoints) {
      return { ...result, records, endpointsUsed };
    }
  }

  if (!endpointsUsed.length) {
    const msg =
      lastBodyError ||
      lastError?.providerData?.Msg ||
      lastError?.providerData?.Message ||
      'eTimeOffice returned no attendance data.';
    throw new HttpError(502, msg, { endpoints });
  }

  // Merged InOut + PunchData endpoints often repeat the same punch times.
  const { records: uniqueRecords } = dedupeApiPunchRecords(records);

  return {
    endpoint: endpointsUsed[0] || c.punchEndpoint,
    endpointsUsed,
    providerRes: { ok: true, status: 200 },
    records: uniqueRecords,
  };
}

export async function fetchEtimePunchesForIsoRange(c, empCode, fromIso, toIso) {
  const chunks = splitIsoDateRange(fromIso, toIso, c.maxDaysPerRequest);
  const allRecords = [];
  const endpointsUsed = new Set();

  for (const chunk of chunks) {
    const result = await fetchEtimePunchDataMerged(c, empCode, chunk.fromDate, chunk.toDate);
    if (!result.providerRes?.ok) {
      const providerStatus = Number(result.providerRes?.status) || 0;
      const msg =
        result.providerData?.Msg ||
        result.providerData?.Message ||
        result.providerData?.message ||
        result.providerData?.Error ||
        (typeof result.providerData?.raw === 'string' ? result.providerData.raw.slice(0, 200) : '') ||
        `eTimeOffice fetch failed (HTTP ${providerStatus || 'unknown'}).`;
      // Never mirror provider 5xx as our 500 — that looks like an ERP bug in the browser.
      const status =
        providerStatus === 401 || providerStatus === 403
          ? 502
          : providerStatus >= 400 && providerStatus < 500
            ? providerStatus
            : 502;
      throw new HttpError(
        status,
        providerStatus >= 500 || !providerStatus
          ? `eTimeOffice returned an error (${providerStatus || 'network'}). Check ETIME_AUTH_CREDENTIALS and try a shorter date range. ${msg}`
          : msg,
        {
          chunk,
          endpoint: result.endpoint,
          providerStatus,
        }
      );
    }
    (result.endpointsUsed || [result.endpoint]).forEach((e) => endpointsUsed.add(e));
    allRecords.push(...(result.records || []));
  }

  const { records: uniqueRecords } = dedupeApiPunchRecords(allRecords);
  return { records: uniqueRecords, endpointsUsed: [...endpointsUsed], chunks: chunks.length };
}

export function getSupabaseServiceClient(getSupabaseUrl, getServiceKey) {
  const url = getSupabaseUrl();
  const key = getServiceKey();
  if (!url || !key) {
    throw new HttpError(
      500,
      'Supabase service role is required for attendance sync. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.server.'
    );
  }
  return createClient(url, key, { auth: { persistSession: false } });
}

export async function upsertPunchRows(supabase, rows) {
  const { rows: unique, inputCount, uniqueCount, collisionCount } = dedupePunchDbRows(rows);
  let upserted = 0;
  const errors = [];

  for (let i = 0; i < unique.length; i += ATTENDANCE_UPSERT_CHUNK) {
    const chunk = unique.slice(i, i + ATTENDANCE_UPSERT_CHUNK);
    const { error, count } = await supabase.from(ATTENDANCE_PUNCH_TABLE).upsert(chunk, {
      onConflict: 'punch_key',
      count: 'exact',
    });
    if (error) {
      errors.push({ chunk: i / ATTENDANCE_UPSERT_CHUNK, message: error.message, code: error.code });
      throw Object.assign(error, { partialUpserted: upserted, errors });
    }
    upserted += count ?? chunk.length;
  }

  return { upserted, inputCount, uniqueCount, collisionCount, errors };
}

/**
 * Upsert the fresh eTimeOffice snapshot, then drop stored punches in that date
 * range that are no longer in the snapshot (so a new punch replaces the old one).
 */
export async function persistPunchSnapshot(supabase, rows, { fromDate, toDate, empCode = 'ALL' } = {}) {
  const prepared = (rows || []).filter((row) => row.punch_date && row.employee_code);
  const upsertResult = await upsertPunchRows(supabase, prepared);
  const fromIso = normalizeDbDate(fromDate);
  const toIso = normalizeDbDate(toDate);
  let removed = 0;
  if (prepared.length && fromIso && toIso) {
    removed = await deleteStalePunchKeys(supabase, prepared, { fromDate: fromIso, toDate: toIso, empCode });
  }
  return { ...upsertResult, removed };
}

async function deleteStalePunchKeys(supabase, freshRows, { fromDate, toDate, empCode }) {
  const fresh = new Set(freshRows.map((row) => row.punch_key).filter(Boolean));
  const code = normalizeAttendanceEmpCode(empCode);
  const scoped = Boolean(code) && code.toUpperCase() !== 'ALL';
  const existing = [];
  let from = 0;
  const pageSize = 1000;

  while (true) {
    let query = supabase
      .from(ATTENDANCE_PUNCH_TABLE)
      .select('punch_key')
      .gte('punch_date', fromDate)
      .lte('punch_date', toDate)
      .order('punch_key', { ascending: true })
      .range(from, from + pageSize - 1);
    if (scoped) query = query.eq('employee_code', code);
    const { data, error } = await query;
    if (error) throw error;
    existing.push(...(data || []).map((row) => row.punch_key).filter(Boolean));
    if (!data || data.length < pageSize) break;
    from += pageSize;
  }

  const stale = existing.filter((key) => !fresh.has(key));
  let removed = 0;
  for (let i = 0; i < stale.length; i += 100) {
    const chunk = stale.slice(i, i + 100);
    const { error } = await supabase.from(ATTENDANCE_PUNCH_TABLE).delete().in('punch_key', chunk);
    if (error) throw error;
    removed += chunk.length;
  }
  return removed;
}

export async function readSyncState(supabase) {
  const { data, error } = await supabase.from('erp_attendance_sync_state').select('*').eq('id', 1).maybeSingle();
  if (error && error.code !== 'PGRST205') throw error;
  return data || null;
}

export async function writeSyncState(supabase, patch) {
  const row = { id: 1, ...patch, updated_at: new Date().toISOString() };
  const { error } = await supabase.from('erp_attendance_sync_state').upsert(row, { onConflict: 'id' });
  if (error && error.code !== 'PGRST205') throw error;
}

/**
 * Full overlap sync: fetch eTimeOffice → upsert erp_attendance_punches → update sync state.
 */
export async function runAttendanceOverlapSync({
  getRequiredEnv,
  getSupabaseUrl,
  getServiceKey,
  empCode = 'ALL',
  fromDate = null,
  toDate = null,
  log = console,
}) {
  const c = etimeCfg(getRequiredEnv);
  const supabase = getSupabaseServiceClient(getSupabaseUrl, getServiceKey);
  const startedAt = new Date().toISOString();

  await writeSyncState(supabase, { last_sync_started_at: startedAt, last_sync_error: null });

  try {
    const prior = await readSyncState(supabase);
    const range = computeSyncDateRange({
      lastSyncEndedAt: prior?.last_sync_ended_at || null,
      overlapHours: c.overlapHours,
      lookbackDays: c.lookbackDays,
      timeZone: c.syncTimezone,
      fromDate: fromDate || null,
      toDate: toDate || null,
    });

    const code = String(empCode || 'ALL').trim() || 'ALL';
    const fetchResult = await fetchEtimePunchesForIsoRange(c, code, range.fromDate, range.toDate);
    const apiRecords = fetchResult.records || [];

    const dbRows = apiRecords.map((r, i) => mapApiPunchToDbRow(r, i));
    const rowsWithDate = dbRows.filter((r) => r.punch_date && r.employee_code);
    const skippedNoDate = dbRows.length - rowsWithDate.length;

    const { upserted, inputCount, uniqueCount, collisionCount, removed } = await persistPunchSnapshot(
      supabase,
      rowsWithDate,
      { fromDate: range.fromDate, toDate: range.toDate, empCode: code }
    );

    const endedAt = new Date().toISOString();
    const summary = {
      ok: true,
      startedAt,
      endedAt,
      empCode: code,
      range,
      apiRecordCount: apiRecords.length,
      mappedCount: dbRows.length,
      skippedNoDateOrEmp: skippedNoDate,
      dedupeInputCount: inputCount,
      dedupeUniqueCount: uniqueCount,
      dedupeCollisions: collisionCount,
      upserted,
      removed,
      endpointsUsed: fetchResult.endpointsUsed,
      dateChunks: fetchResult.chunks,
    };

    await writeSyncState(supabase, {
      last_sync_started_at: startedAt,
      last_sync_ended_at: endedAt,
      last_sync_from_date: range.fromDate,
      last_sync_to_date: range.toDate,
      last_sync_record_count: upserted,
      last_sync_api_count: apiRecords.length,
      last_sync_error: null,
    });

    log.info?.('[attendance-sync]', JSON.stringify(summary)) || log.log('[attendance-sync]', summary);
    return summary;
  } catch (err) {
    const message = err?.message || String(err);
    await writeSyncState(supabase, {
      last_sync_started_at: startedAt,
      last_sync_error: message,
    }).catch(() => {});
    log.error?.('[attendance-sync]', message, err) || log.error('[attendance-sync]', err);
    throw err;
  }
}

/** Default Auto Sync clock times (Asia/Kolkata unless ETIME_SYNC_TIMEZONE overrides). */
export const DEFAULT_ATTENDANCE_SYNC_SCHEDULE = Object.freeze([
  '09:00',
  '11:00',
  '13:00',
  '14:00',
  '19:00',
]);

let syncTimer = null;
let syncInFlight = null;
let lastCronSlotKey = null;
let cronRuntime = {
  enabled: false,
  mode: 'off',
  schedule: [],
  timezone: 'Asia/Kolkata',
  intervalMs: null,
  nextHint: null,
};

function parseHhMm(value) {
  const m = String(value || '')
    .trim()
    .match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return null;
  }
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/** Parse `ETIME_SYNC_SCHEDULE` (comma-separated HH:mm). Empty → defaults. */
export function parseAttendanceSyncSchedule(raw, fallback = DEFAULT_ATTENDANCE_SYNC_SCHEDULE) {
  const parts = String(raw ?? '')
    .split(/[,;\s]+/)
    .map((p) => parseHhMm(p))
    .filter(Boolean);
  const unique = [...new Set(parts)].sort();
  return unique.length ? unique : [...fallback];
}

export function zonedClockParts(date = new Date(), timeZone = 'Asia/Kolkata') {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const bag = {};
  for (const part of fmt.formatToParts(date)) {
    if (part.type !== 'literal') bag[part.type] = part.value;
  }
  const year = Number(bag.year);
  const month = Number(bag.month);
  const day = Number(bag.day);
  const hour = Number(bag.hour);
  const minute = Number(bag.minute);
  const second = Number(bag.second);
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    dateKey: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    hhmm: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
  };
}

/** Match current local clock to a schedule slot (same calendar minute). */
export function matchAttendanceSyncScheduleSlot(schedule, timeZone, now = new Date()) {
  const parts = zonedClockParts(now, timeZone);
  const hhmm = `${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`;
  if (!(schedule || []).includes(hhmm)) return null;
  return { slot: hhmm, key: `${parts.dateKey}|${hhmm}`, parts };
}

function nextScheduleHint(schedule, timeZone, now = new Date()) {
  const parts = zonedClockParts(now, timeZone);
  const nowMinutes = parts.hour * 60 + parts.minute;
  for (const slot of schedule || []) {
    const [hh, mm] = slot.split(':').map(Number);
    if (hh * 60 + mm > nowMinutes) return `today ${slot}`;
  }
  return schedule?.length ? `tomorrow ${schedule[0]}` : null;
}

async function runAttendanceOverlapSyncWithRetries(opts, { attempts = 3, baseDelayMs = 8_000 } = {}) {
  let lastErr;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await runAttendanceOverlapSync(opts);
    } catch (err) {
      lastErr = err;
      const retryable =
        isTransientEtimeNetworkError(err) ||
        /timed out|timeout|ECONNRESET|fetch failed|502|503|429/i.test(String(err?.message || ''));
      if (!retryable || i >= attempts - 1) break;
      const delay = baseDelayMs * (i + 1);
      opts.log?.warn?.(
        `[attendance-sync-cron] retry ${i + 1}/${attempts - 1} in ${delay}ms: ${err?.message || err}`
      );
      await sleep(delay);
    }
  }
  throw lastErr;
}

/** Single-flight wrapper so cron ticks do not overlap. */
export async function runAttendanceOverlapSyncExclusive(opts) {
  if (syncInFlight) {
    return { ok: false, skipped: true, reason: 'already_running' };
  }
  const pending = runAttendanceOverlapSyncWithRetries(opts).finally(() => {
    if (syncInFlight === pending) syncInFlight = null;
  });
  syncInFlight = pending;
  return pending;
}

export function getAttendanceSyncCronStatus() {
  return {
    ...cronRuntime,
    inFlight: Boolean(syncInFlight),
    lastCronSlotKey,
    nextHint: cronRuntime.enabled
      ? nextScheduleHint(cronRuntime.schedule, cronRuntime.timezone)
      : null,
  };
}

export function startAttendanceSyncCron({ getRequiredEnv, getSupabaseUrl, getServiceKey, log = console }) {
  if (syncTimer) {
    clearInterval(syncTimer);
    syncTimer = null;
  }

  const enabled = String(process.env.ETIME_SYNC_CRON_ENABLED || '').toLowerCase() === 'true';
  const timezone =
    String(process.env.ETIME_SYNC_TIMEZONE || 'Asia/Kolkata').trim() || 'Asia/Kolkata';
  const modeRaw = String(process.env.ETIME_SYNC_MODE || 'clock').trim().toLowerCase();
  const schedule = parseAttendanceSyncSchedule(process.env.ETIME_SYNC_SCHEDULE);
  const intervalMs = Math.max(60_000, Number(process.env.ETIME_SYNC_INTERVAL_MS || 900_000));

  cronRuntime = {
    enabled,
    mode: enabled ? (modeRaw === 'interval' ? 'interval' : 'clock') : 'off',
    schedule: modeRaw === 'interval' ? [] : schedule,
    timezone,
    intervalMs: modeRaw === 'interval' ? intervalMs : null,
    nextHint: null,
  };

  if (!enabled) {
    log.info?.('[attendance-sync-cron] disabled (set ETIME_SYNC_CRON_ENABLED=true)');
    return null;
  }

  const runOpts = { getRequiredEnv, getSupabaseUrl, getServiceKey, log };

  const fire = async (reason) => {
    try {
      const result = await runAttendanceOverlapSyncExclusive(runOpts);
      if (result?.skipped) {
        log.info?.(`[attendance-sync-cron] skipped (${result.reason}) during ${reason}`);
        return;
      }
      log.info?.(`[attendance-sync-cron] completed (${reason})`);
    } catch (err) {
      log.error?.('[attendance-sync-cron]', err?.message || err);
    }
  };

  if (cronRuntime.mode === 'interval') {
    syncTimer = setInterval(() => {
      void fire('interval');
    }, intervalMs);
    cronRuntime.nextHint = `every ${Math.round(intervalMs / 60000)} min`;
    log.info?.(`[attendance-sync-cron] interval mode every ${intervalMs}ms`);
    return syncTimer;
  }

  // Clock mode: poll every 30s; fire once per schedule slot (idempotent upserts).
  const pollMs = Math.max(15_000, Number(process.env.ETIME_SYNC_POLL_MS || 30_000));
  syncTimer = setInterval(() => {
    const match = matchAttendanceSyncScheduleSlot(schedule, timezone);
    cronRuntime.nextHint = nextScheduleHint(schedule, timezone);
    if (!match) return;
    if (lastCronSlotKey === match.key) return;
    lastCronSlotKey = match.key;
    void fire(`clock ${match.slot}`);
  }, pollMs);

  cronRuntime.nextHint = nextScheduleHint(schedule, timezone);
  log.info?.(
    `[attendance-sync-cron] clock mode ${schedule.join(', ')} (${timezone}); poll ${pollMs}ms`
  );
  return syncTimer;
}
