import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import dotenv from 'dotenv';
import fs from 'fs';
import crypto from 'crypto';
import multer from 'multer';
import path from 'path';
import { fileURLToPath } from 'url';
import { findSignedQrCode, signedQrToImageDataUrl } from '../shared/eInvoiceQr.mjs';
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createClient } from '@supabase/supabase-js';
import {
  etimeCfg,
  fetchEtimePunchDataMerged,
  fetchEtimePunchesForIsoRange,
  getSupabaseServiceClient,
  normalizeEtimeDate,
  runAttendanceOverlapSyncExclusive,
  startAttendanceSyncCron,
  getAttendanceSyncCronStatus,
  readSyncState,
  uniqueEtimePunchEndpoints,
  persistPunchSnapshot,
} from './attendanceEtime.js';
import { mapApiPunchToDbRow } from '../shared/attendancePunchSync.mjs';
import { adminUpdateProfile } from './adminProfileApi.js';
import { adminCreateUser } from './adminCreateUserApi.js';
import { adminResetUserPassword } from './adminResetUserPasswordApi.js';
import { hrCreateSiteLogin } from './hrCreateSiteLoginApi.js';
import { adminBulkCreateUsers } from './adminBulkCreateUserApi.js';
import { adminBulkDeleteUsers } from './adminBulkDeleteUserApi.js';
import { fetchAllLeaveInboxTables, parseLeaveOverlapRange } from './adminLeaveRequestsApi.js';
import { fetchAllTourInboxTables } from './adminTourRequestsApi.js';
import { fetchAllWfhInboxTables } from './adminWfhRequestsApi.js';
import { createAuthMiddleware } from './authMiddleware.js';
import { sendCrmOutreachCampaign } from './crmOutreachSendApi.js';
import {
  personalSenderMailboxes,
  restrictedSenderMailboxes,
  userEmailsFromRequest,
} from './mail/senderAccess.js';
import {
  listInHouseEmployees,
  listInHouseSenders,
  processInHouseCampaignBatch,
  startInHouseCampaign,
} from './crmInHouseMailApi.js';
import { registerAdminRecruitmentRoutes, startAdminRecruitmentAutomation } from './adminRecruitmentApi.js';
import { registerAdminEmployeeDocumentsRoutes } from './adminEmployeeDocumentsApi.js';
import { registerItSupportNotifyRoutes } from './itSupportNotifyApi.js';
import { registerAdminSurveyRoutes } from './adminSurveysApi.js';
import { registerItSupportR2Routes } from './itSupportR2Api.js';
import { registerIndusLmsRoutes } from './indusLmsApi.js';
import { registerIndusLmsR2Routes } from './indusLmsR2Api.js';
import { startPayrollMisAlerts } from './payrollMisAlerts.js';
import { isAllowedCorsOrigin, isLocalDevOrigin } from './corsAllowOrigin.js';
import { startProbationReviewReminders } from './probationReviewReminders.js';
import {
  PERSONAL_LETTERS_R2_PREFIX,
  PERSONAL_LETTERS_TABLE,
  renderStoredPersonalLetter,
  runPersonalLetterCards,
  startPersonalLetterCards,
} from './personalLetterCards.js';
import { canEmailCtcDetails, resolveCtcEmailRecipient, sendCtcDetailsEmail } from './salaryCtcEmailApi.js';
import {
  listExitEmailSenders,
  resolveExitEmailRecipient,
  sendExitDocumentsEmail,
  stageExitEmailAttachment,
} from './employeeExitEmailApi.js';
import { notifyOcSignoffAssignees } from './ocSignoffNotifyApi.js';
import { notifyPoWfMail } from './poWfMailApi.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

/**
 * Merge env files so an empty `KEY=` in one file does not block a real value in another.
 * Later files override earlier when the new value is non-empty after trim.
 */
function normalizeEnvValue(val) {
  let s = String(val ?? '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

const _envSourceMap = {};

function mergeDotenvFiles() {
  const isStaging = String(process.env.ERP_ENV || '').toLowerCase() === 'staging';
  const envSearchPaths = [
    path.join(repoRoot, '.env'),
    path.join(repoRoot, '.env.local'),
  ];
  if (isStaging) {
    envSearchPaths.push(path.join(repoRoot, '.env.staging'));
    envSearchPaths.push(path.join(repoRoot, '.env.server.staging'));
  }
  envSearchPaths.push(
    path.join(repoRoot, '.envserver'),
    path.join(repoRoot, '.env.server'),
    path.join(__dirname, '.env.server')
  );
  const TRACKED_KEYS = new Set([
    'SUPABASE_URL', 'VITE_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY',
    'SUPABASE_SERVICE_KEY', 'SERVICE_ROLE_KEY', 'SUPABASE_ANON_KEY',
    'VITE_SUPABASE_ANON_KEY', 'ERP_ENV', 'CORS_ORIGINS',
  ]);
  for (const filePath of envSearchPaths) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const parsed = dotenv.parse(fs.readFileSync(filePath, 'utf8'));
      for (const [key, value] of Object.entries(parsed)) {
        const normalized = normalizeEnvValue(value);
        if (normalized === '') continue;
        process.env[key] = normalized;
        if (TRACKED_KEYS.has(key)) {
          _envSourceMap[key] = path.relative(repoRoot, filePath) || filePath;
        }
      }
    } catch {
      /* ignore missing or unreadable env files */
    }
  }
}

mergeDotenvFiles();

function getSupabaseProjectRefFromUrl(url) {
  const m = String(url || '').match(/https?:\/\/([^.]+)\.supabase\.co/i);
  return m ? m[1] : '';
}

function decodeJwtPayloadJson(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length < 2) return null;
    let b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4;
    if (pad) b64 += '='.repeat(4 - pad);
    // Prefer base64; avoid base64url encoding (missing on some Node builds).
    const json = Buffer.from(b64, 'base64').toString('utf8');
    return JSON.parse(json);
  } catch {
    return null;
  }
}

function getSupabaseProjectRefFromJwt(token) {
  try {
    const payload = decodeJwtPayloadJson(token);
    if (!payload) return '';
    const fromRef = String(payload?.ref || '').trim();
    if (fromRef) return fromRef;
    const iss = String(payload?.iss || '').trim();
    const fromIss = iss.match(/https?:\/\/([^.]+)\.supabase\.co/i);
    return fromIss ? fromIss[1] : '';
  } catch {
    return '';
  }
}

/** Live website (indus-erp.in) — must never share a staging Supabase project. */
const PRODUCTION_SUPABASE_PROJECT_REF = 'wbyzhknaqcjqqtwopupl';
/** Approved staging project (org indus-erp-staging). */
const APPROVED_STAGING_SUPABASE_PROJECT_REF = 'qpxytpicoledzeekpfjj';
/** Retired staging project. Must not be used. */
const STAGING_SUPABASE_PROJECT_REF = 'xjzhlbpgnpcmbdlufhwo';
const NON_PRODUCTION_SUPABASE_REFS = new Set([
  APPROVED_STAGING_SUPABASE_PROJECT_REF,
  STAGING_SUPABASE_PROJECT_REF,
]);

/** Supabase API keys are JWTs; service_role can read `profiles`, anon cannot (RLS). */
function isSupabaseServiceRoleKey(key) {
  const k = String(key || '').trim();
  // New Supabase secret keys (not JWTs)
  if (k.startsWith('sb_secret_')) return true;
  try {
    const payload = decodeJwtPayloadJson(k);
    return payload?.role === 'service_role';
  } catch {
    return false;
  }
}

/**
 * @returns {'ok'|'missing'|'not_service_role'|'project_mismatch'|'unreadable_key_ref'}
 */
function diagnoseServiceRoleKey(url, svcKey) {
  const key = String(svcKey || '').trim();
  if (!key) return 'missing';
  if (!isSupabaseServiceRoleKey(key)) return 'not_service_role';
  // New secret keys do not embed project ref — accept when URL is configured.
  if (key.startsWith('sb_secret_')) return url ? 'ok' : 'missing';
  const urlRef = getSupabaseProjectRefFromUrl(url);
  const keyRef = getSupabaseProjectRefFromJwt(key);
  if (!keyRef) return 'unreadable_key_ref';
  if (urlRef && keyRef !== urlRef) return 'project_mismatch';
  return 'ok';
}

function serviceRoleMatchesUrl(url, svcKey) {
  return diagnoseServiceRoleKey(url, svcKey) === 'ok';
}

function getRawSupabaseServiceRoleKey() {
  return normalizeEnvValue(
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.SUPABASE_SERVICE_KEY ||
      process.env.SERVICE_ROLE_KEY
  );
}

function isStagingErpEnv() {
  return String(process.env.ERP_ENV || '').toLowerCase() === 'staging';
}

/**
 * Production hosts stay pinned to the live Supabase project.
 * A staging host (ERP_ENV=staging) must use its own project. It refuses the
 * production project and the retired staging project so a test deploy cannot
 * read or write company data.
 */
function applyEnvironmentSupabasePin() {
  if (isStagingErpEnv()) {
    const url = normalizeEnvValue(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL).replace(/\/+$/, '');
    const urlRef = getSupabaseProjectRefFromUrl(url);
    if (!url || urlRef === PRODUCTION_SUPABASE_PROJECT_REF || urlRef === STAGING_SUPABASE_PROJECT_REF) {
      // eslint-disable-next-line no-console
      console.error(
        '[server] Staging refused to start. ERP_ENV=staging must use the indus-erp-staging Supabase project, ' +
          `not production (${PRODUCTION_SUPABASE_PROJECT_REF}) and not the retired project (${STAGING_SUPABASE_PROJECT_REF}).`
      );
      process.exit(1);
    }
    process.env.SUPABASE_URL = url;
    const anon = normalizeEnvValue(process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY);
    if (anon) process.env.SUPABASE_ANON_KEY = anon;
    return;
  }

  const rawKey = getRawSupabaseServiceRoleKey();
  const keyRef = getSupabaseProjectRefFromJwt(rawKey);
  const currentUrl = normalizeEnvValue(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL);
  const urlRef = getSupabaseProjectRefFromUrl(currentUrl);
  const productionUrl = `https://${PRODUCTION_SUPABASE_PROJECT_REF}.supabase.co`;

  // Production key wins: align URL so attendance auth never rejects a valid prod key.
  if (keyRef === PRODUCTION_SUPABASE_PROJECT_REF && urlRef !== PRODUCTION_SUPABASE_PROJECT_REF) {
    // eslint-disable-next-line no-console
    console.warn(
      `[server] Auto-pinning SUPABASE_URL to production (${PRODUCTION_SUPABASE_PROJECT_REF}); ` +
        `was "${urlRef || 'missing'}" but service_role key is production.`
    );
    process.env.SUPABASE_URL = productionUrl;
    return;
  }

  // Accidental staging URL on a non-staging host → pin to production.
  if (NON_PRODUCTION_SUPABASE_REFS.has(urlRef) && keyRef !== urlRef) {
    // eslint-disable-next-line no-console
    console.warn(
      `[server] Auto-pinning SUPABASE_URL to production (${PRODUCTION_SUPABASE_PROJECT_REF}); ` +
        `non-staging host had staging URL.`
    );
    process.env.SUPABASE_URL = productionUrl;
  }

  // Ensure JWT validation works even when SERVICE_ROLE_KEY is missing on the host.
  if (!normalizeEnvValue(process.env.SUPABASE_ANON_KEY)) {
    const viteAnon = normalizeEnvValue(process.env.VITE_SUPABASE_ANON_KEY);
    if (viteAnon) process.env.SUPABASE_ANON_KEY = viteAnon;
  }
}

function getSupabaseUrlForServer() {
  return normalizeEnvValue(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL).replace(/\/+$/, '');
}

function getSupabaseServiceRoleKeyForServer() {
  const raw = getRawSupabaseServiceRoleKey();
  const url = getSupabaseUrlForServer();
  const diagnosis = diagnoseServiceRoleKey(url, raw);
  if (diagnosis !== 'ok') {
    if (raw) {
      const keyRef = getSupabaseProjectRefFromJwt(raw);
      const urlRef = getSupabaseProjectRefFromUrl(url);
      const keySource =
        _envSourceMap['SUPABASE_SERVICE_ROLE_KEY'] ||
        _envSourceMap['SUPABASE_SERVICE_KEY'] ||
        _envSourceMap['SERVICE_ROLE_KEY'] ||
        'unknown';
      const urlSource = _envSourceMap['SUPABASE_URL'] || _envSourceMap['VITE_SUPABASE_URL'] || 'unknown';
      // eslint-disable-next-line no-console
      console.error(
        `[server] SERVICE_ROLE_KEY REJECTED (${diagnosis}): key project="${keyRef || 'n/a'}" (from ${keySource}) ` +
          `URL project="${urlRef || 'n/a'}" (from ${urlSource}). ` +
          `Fix .env.server on the API host: use the service_role key from Supabase project ${urlRef || PRODUCTION_SUPABASE_PROJECT_REF}, then pm2 restart.`
      );
    }
    return '';
  }
  return raw;
}

function getSupabaseAnonKeyForServer() {
  return normalizeEnvValue(process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY);
}

/**
 * Production self-heal: if SERVICE_ROLE_KEY is missing/invalid, load it from
 * committed .env.server.example (same production project as indus-erp.in).
 * Staging hosts (ERP_ENV=staging) never use this path.
 */
function ensureProductionServiceRoleFromExample() {
  if (isStagingErpEnv()) return;

  // Prefer post-pin URL; if unset, assume live production project.
  const url = normalizeEnvValue(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL).replace(
    /\/+$/,
    ''
  );
  const urlRef = getSupabaseProjectRefFromUrl(url);
  // Skip when clearly pointed at a staging project.
  if (NON_PRODUCTION_SUPABASE_REFS.has(urlRef)) return;

  const probeUrl = url || `https://${PRODUCTION_SUPABASE_PROJECT_REF}.supabase.co`;
  const current = getRawSupabaseServiceRoleKey();
  if (diagnoseServiceRoleKey(probeUrl, current) === 'ok') return;

  // Do not embed or auto-heal production JWTs from source/example files.
  // Operators must set SUPABASE_SERVICE_ROLE_KEY (or PROD_SUPABASE_SERVICE_ROLE_KEY) in .env.server.
  // eslint-disable-next-line no-console
  console.error(
    '[server] SUPABASE_SERVICE_ROLE_KEY is missing or invalid for production. ' +
      'Set it in .env.server (Dashboard → Project Settings → API → service_role). ' +
      'Auto-heal from committed secrets is disabled.'
  );
}

ensureProductionServiceRoleFromExample();
applyEnvironmentSupabasePin();
// Pin may rewrite SUPABASE_URL to production — heal again afterward.
ensureProductionServiceRoleFromExample();

/**
 * Prefer service_role for presign auth (can read profiles). If unset, fall back to anon key +
 * JWT user_metadata.role (same anon key already exposed to the browser via Vite).
 */
function getSupabaseAuthKeyForR2Presign() {
  const svc = getSupabaseServiceRoleKeyForServer();
  if (svc && isSupabaseServiceRoleKey(svc)) {
    return { key: svc, canQueryProfiles: true };
  }
  const anon = getSupabaseAnonKeyForServer();
  if (anon) {
    return { key: anon, canQueryProfiles: false };
  }
  if (svc) {
    return { key: svc, canQueryProfiles: false };
  }
  return { key: '', canQueryProfiles: false };
}

let r2AnonAuthFallbackWarned = false;

class HttpError extends Error {
  constructor(status, message, details = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = Number(status) || 500;
    this.details = details;
  }
}

const app = express();
const PORT = Number(process.env.PORT || process.env.SERVER_PORT || 8787);
const IS_PRODUCTION = String(process.env.NODE_ENV || '').toLowerCase() === 'production';
const debugInvoiceSnapshots = new Map();
const DEBUG_SNAPSHOT_MAX = 200;

// nginx terminates TLS and sets X-Forwarded-*; required for rate-limit + client IP.
app.set('trust proxy', 1);

const corsOrigins = String(process.env.CORS_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);
app.use(
  cors({
    origin: corsOrigins.length
      ? (origin, cb) => {
          // Reflect allowed origins (including www ↔ apex siblings). Deny with
          // cb(null, false) — never next(Error) — so same-origin POSTs from an
          // unlisted sibling host are not aborted before public portal uploads run.
          if (isAllowedCorsOrigin(origin, corsOrigins)) cb(null, true);
          else if (!IS_PRODUCTION && isLocalDevOrigin(origin)) cb(null, true);
          else cb(null, false);
        }
      : true,
    credentials: true,
  })
);
// Exit-document email sends up to 3 PDF attachments as base64 in JSON (~33% larger than binary).
// 35mb leaves buffer above 3 × ~5MB files + JSON overhead.
app.use(express.json({ limit: '35mb' }));

const {
  requireAuth,
  requireAdmin,
  requireBillingAccess,
  requireHrOrAdmin,
  requireAttendanceAdmin,
  requireCrmOutreachAccess,
  requireCrmInHouseMailAccess,
  requireSoftwareSubscriptionsR2,
  requireItSupportR2,
  requireFleetR2,
  requireHrCallingR2,
  requireAdminPoliciesR2,
  requireCommercialPoR2,
  requireMarketingExpoR2,
  requireFireTenderR2,
  requirePettyCashR2,
  requireIndusLmsAdmin,
  requireIndusLmsLearner,
} = createAuthMiddleware({
  getSupabaseUrl: getSupabaseUrlForServer,
  getServiceRoleKey: getSupabaseServiceRoleKeyForServer,
  getAnonKey: getSupabaseAnonKeyForServer,
  HttpError,
});

const apiRateLimit = rateLimit({
  windowMs: 60_000,
  max: 180,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => {
    const path = String(req.originalUrl || req.url || '').split('?')[0];
    // Leave inbox is one HR dashboard read; do not count it toward the global cap
    // (list + counts + Strict Mode + realtime used to 429 and fall back to slow RLS).
    if (
      req.method === 'GET' &&
      (path === '/api/admin/leave-requests' ||
        path === '/api/admin/tour-requests' ||
        path === '/api/admin/wfh-requests')
    ) {
      return true;
    }
    // Public candidate/employee portals have their own limiter — keep them off the ERP cap.
    if (
      path.startsWith('/api/recruitment-portal/') ||
      path.startsWith('/api/employee-document-portal/')
    ) {
      return true;
    }
    return false;
  },
});
const einvoiceRateLimit = rateLimit({
  windowMs: 60_000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
});
app.use('/api', apiRateLimit);

/** R2 object keys for software-subscriptions page; presign-get only signs keys under this prefix. */
const R2_SOFTWARE_SUB_KEY_PREFIX = 'software-subscriptions/';
const R2_IT_SUPPORT_KEY_PREFIX = 'it-support/';
const R2_IT_SUPPORT_MAX_BYTES = 10 * 1024 * 1024;
const R2_HR_CALLING_KEY_PREFIX = 'hr-calling/';
const R2_ADMIN_POLICIES_KEY_PREFIX = 'admin-policies/';
const R2_ADMIN_JOINING_KEY_PREFIX = 'admin-joining/';
const R2_ADMIN_PERSONAL_LETTERS_KEY_PREFIX = PERSONAL_LETTERS_R2_PREFIX;
const R2_COMMERCIAL_PO_KEY_PREFIX = 'commercial-po/';
const R2_MARKETING_EXPO_KEY_PREFIX = 'marketing-expo/';
const R2_COMMERCIAL_PO_FOLDERS = new Set(['po-copy', 'scope-of-work', 'penalty-clause']);
const R2_FIRE_TENDER_KEY_PREFIX = 'fire-tender/tenders/';
const R2_PETTY_CASH_KEY_PREFIX = 'petty-cash/';
const R2_PRESIGN_GET_EXPIRES_SEC = 600;
const R2_MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const R2_COMMERCIAL_PO_MAX_BYTES = 100 * 1024 * 1024;
const R2_FIRE_TENDER_MAX_BYTES = 50 * 1024 * 1024;

const R2_ALLOWED_EXT = new Set(['pdf', 'jpg', 'jpeg', 'png', 'webp', 'xlsx', 'xls', 'doc', 'docx']);
const R2_EXT_TO_CONTENT_TYPE = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

let r2S3Client = null;

function getR2S3Client() {
  if (r2S3Client) return r2S3Client;
  const endpoint = String(process.env.R2_ENDPOINT || '').trim();
  const accessKeyId = String(process.env.R2_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = String(process.env.R2_SECRET_ACCESS_KEY || '').trim();
  if (!endpoint || !accessKeyId || !secretAccessKey) {
    throw new HttpError(500, 'R2 is not configured. Set R2_ENDPOINT, R2_ACCESS_KEY_ID, and R2_SECRET_ACCESS_KEY on the server.');
  }
  r2S3Client = new S3Client({
    region: 'auto',
    endpoint,
    credentials: { accessKeyId, secretAccessKey },
    forcePathStyle: true,
  });
  return r2S3Client;
}

/** Bucket name in Cloudflare (not a path prefix; uploads use keys like software-subscriptions/...). */
const R2_DEFAULT_BUCKET = 'indus-erp-uploads';

function getR2BucketName() {
  const b = String(process.env.R2_BUCKET || process.env.R2_BUCKET_NAME || R2_DEFAULT_BUCKET).trim();
  return b || R2_DEFAULT_BUCKET;
}

function sanitizeR2UploadFileName(name) {
  return String(name || 'file')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 120);
}

function fileExtFromName(name) {
  const m = String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/);
  return m ? m[1] : '';
}

function isUuidLike(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || '').trim());
}

function resolveR2ContentType(fileName, contentType) {
  const ext = fileExtFromName(fileName);
  if (!R2_ALLOWED_EXT.has(ext)) {
    throw new HttpError(400, `File type not allowed. Allowed: ${[...R2_ALLOWED_EXT].join(', ')}`);
  }
  const trimmed = String(contentType || '').trim().toLowerCase();
  if (trimmed && trimmed !== 'application/octet-stream') {
    return trimmed;
  }
  return R2_EXT_TO_CONTENT_TYPE[ext] || 'application/octet-stream';
}

const r2InvoiceUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: R2_MAX_ATTACHMENT_BYTES },
});

const r2CommercialPoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: R2_COMMERCIAL_PO_MAX_BYTES },
});

const r2FireTenderUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: R2_FIRE_TENDER_MAX_BYTES },
});

const r2ItSupportUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: R2_IT_SUPPORT_MAX_BYTES },
});

const adminRecruitment = registerAdminRecruitmentRoutes(app, {
  requireAuth,
  getSupabaseUrl: getSupabaseUrlForServer,
  getServiceKey: getSupabaseServiceRoleKeyForServer,
  getAnonKey: getSupabaseAnonKeyForServer,
  getR2Client: getR2S3Client,
  getR2Bucket: getR2BucketName,
  upload: r2InvoiceUpload,
});

registerItSupportNotifyRoutes(app, { requireAuth });

registerAdminEmployeeDocumentsRoutes(app, {
  requireAuth,
  getSupabaseUrl: getSupabaseUrlForServer,
  getServiceKey: getSupabaseServiceRoleKeyForServer,
  getAnonKey: getSupabaseAnonKeyForServer,
  getR2Client: getR2S3Client,
  getR2Bucket: getR2BucketName,
  upload: r2InvoiceUpload,
});

registerItSupportR2Routes(app, {
  requireAuth,
  requireItSupportR2,
  getR2Client: getR2S3Client,
  getR2Bucket: getR2BucketName,
});

registerAdminSurveyRoutes(app, {
  requireHrOrAdmin,
  getSupabaseUrl: getSupabaseUrlForServer,
  getServiceKey: getSupabaseServiceRoleKeyForServer,
});

registerIndusLmsR2Routes(app, {
  requireAuth,
  requireIndusLmsAdmin,
  requireIndusLmsLearner,
  getR2Client: getR2S3Client,
  getR2Bucket: getR2BucketName,
  createServiceClient: () =>
    createClient(getSupabaseUrlForServer(), getSupabaseServiceRoleKeyForServer(), {
      auth: { persistSession: false, autoRefreshToken: false },
    }),
});

registerIndusLmsRoutes(app, {
  requireAuth,
  requireIndusLmsAdmin,
  requireIndusLmsLearner,
  getSupabaseUrl: getSupabaseUrlForServer,
  getServiceKey: getSupabaseServiceRoleKeyForServer,
  publicAppOrigin: () =>
    String(process.env.PUBLIC_APP_ORIGIN || process.env.APP_ORIGIN || process.env.VITE_APP_ORIGIN || '').trim() ||
    null,
});

/** In-memory short share codes for commercial PO docs (24h). */
const commercialPoShareLinks = new Map();
const COMMERCIAL_PO_SHARE_TTL_MS = 24 * 60 * 60 * 1000;

function pruneCommercialPoShareLinks() {
  const now = Date.now();
  for (const [code, entry] of commercialPoShareLinks.entries()) {
    if (!entry || entry.expiresAt <= now) commercialPoShareLinks.delete(code);
  }
}

function assertCommercialPoObjectKeyAllowed(objectKey) {
  const key = String(objectKey || '').trim();
  if (!key.startsWith(R2_COMMERCIAL_PO_KEY_PREFIX) || key.includes('..') || key.includes('//')) {
    throw new HttpError(400, 'Invalid object key.');
  }
  const parts = key.split('/').filter(Boolean);
  // commercial-po/{poId}/{folder}/{file}
  if (parts.length < 4 || parts[0] !== 'commercial-po') {
    throw new HttpError(400, 'Invalid object key.');
  }
  if (!R2_COMMERCIAL_PO_FOLDERS.has(parts[2])) {
    throw new HttpError(400, 'Invalid object key folder.');
  }
}

function assertFireTenderObjectKeyAllowed(objectKey) {
  const key = String(objectKey || '').trim();
  if (!key.startsWith(R2_FIRE_TENDER_KEY_PREFIX) || key.includes('..') || key.includes('//')) {
    throw new HttpError(400, 'Invalid object key.');
  }
  const parts = key.split('/').filter(Boolean);
  // fire-tender/tenders/{tenderId}/{file}
  if (parts.length < 4 || parts[0] !== 'fire-tender' || parts[1] !== 'tenders') {
    throw new HttpError(400, 'Invalid object key.');
  }
}

/** Strip trailing slashes — Supabase client can mis-route auth with a trailing `/`. */
function normalizeSupabaseUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

let r2AuthSupabaseClient = null;
let r2AuthSupabaseClientKey = '';

function getR2AuthSupabaseClient() {
  const supabaseUrl = getSupabaseUrlForServer();
  const { key: supabaseKey, canQueryProfiles } = getSupabaseAuthKeyForR2Presign();
  if (!supabaseUrl) {
    throw new HttpError(
      500,
      'Server missing Supabase URL. Set SUPABASE_URL or VITE_SUPABASE_URL in the project root .env or .env.server.'
    );
  }
  if (!supabaseKey) {
    throw new HttpError(
      500,
      'Server missing a Supabase API key for presign. Set SUPABASE_SERVICE_ROLE_KEY in .env.server (recommended), or set VITE_SUPABASE_ANON_KEY in .env for local dev (role from JWT metadata only).'
    );
  }
  if (!canQueryProfiles && !r2AnonAuthFallbackWarned) {
    r2AnonAuthFallbackWarned = true;
    // eslint-disable-next-line no-console
    console.warn(
      '[server] R2 presign auth: SUPABASE_SERVICE_ROLE_KEY not set; using anon key. Role comes from JWT user_metadata only. Add service_role to .env.server if you rely on the profiles table for roles.'
    );
  }
  const cacheKey = `${supabaseUrl}|${supabaseKey.slice(0, 12)}`;
  if (r2AuthSupabaseClient && r2AuthSupabaseClientKey === cacheKey) {
    return r2AuthSupabaseClient;
  }
  r2AuthSupabaseClient = createClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  r2AuthSupabaseClientKey = cacheKey;
  return r2AuthSupabaseClient;
}

function normalizeSoftwareSubObjectKey(raw) {
  return String(raw || '')
    .trim()
    .replace(/^\/+/, '');
}

function normalizeItSupportObjectKey(raw) {
  return String(raw || '')
    .trim()
    .replace(/^\/+/, '');
}

/** Valid JWT only. Do not use as the R2 permission gate — login ≠ module access. */
async function requireSessionForSoftwareSubscriptionsR2(req) {
  const authHeader = req.headers.authorization || '';
  const jwt = authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : '';
  if (!jwt) throw new HttpError(401, 'Missing Authorization Bearer token.');

  const client = getR2AuthSupabaseClient();
  let userData;
  let error;
  try {
    ({ data: userData, error } = await client.auth.getUser(jwt));
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[server] R2 session verify failed:', err?.message || err);
    throw new HttpError(503, 'Could not verify session with Supabase. Try again in a moment.');
  }
  if (error || !userData?.user) throw new HttpError(401, 'Invalid or expired session.');
  return userData.user;
}

/** Fleet (vehicle documents, drivers): R2 keys under fleet/{documents|drivers}/{userId}/{segment}/… */
const R2_FLEET_KEY_PREFIX = 'fleet/';

function normalizeFleetUploadSegment(raw) {
  const s = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 80);
  return s.length >= 4 ? s : '';
}

function getFleetKeyPrefixForScope(scope) {
  if (scope === 'documents') return 'fleet/documents/';
  if (scope === 'drivers') return 'fleet/drivers/';
  return null;
}

/** Prefix + path shape only. Module gate (operations/fleet) is the permission check. */
function assertFleetObjectKeyAllowed(objectKey) {
  const key = String(objectKey || '').trim();
  if (!key.startsWith(R2_FLEET_KEY_PREFIX) || key.includes('..') || key.includes('//')) {
    throw new HttpError(400, 'Invalid object key.');
  }
  const parts = key.split('/').filter(Boolean);
  if (parts.length < 4 || parts[0] !== 'fleet') {
    throw new HttpError(400, 'Invalid object key.');
  }
  if (!['documents', 'drivers'].includes(parts[1])) {
    throw new HttpError(400, 'Invalid object key.');
  }
}

function assertFleetObjectKeyAllowedForUser(objectKey, _userId) {
  assertFleetObjectKeyAllowed(objectKey);
}

function getRequiredEnv(name) {
  const v = process.env[name];
  if (!v || !String(v).trim()) {
    throw new HttpError(500, `Missing required server env: ${name}`);
  }
  return String(v).trim();
}

function cfg() {
  return {
    baseUrl: (process.env.WHITEBOOKS_BASE_URL || 'https://api.whitebooks.in').trim(),
    email: getRequiredEnv('WHITEBOOKS_EMAIL'),
    username: getRequiredEnv('WHITEBOOKS_USERNAME'),
    password: getRequiredEnv('WHITEBOOKS_PASSWORD'),
    ipAddress: getRequiredEnv('WHITEBOOKS_IP_ADDRESS'),
    clientId: getRequiredEnv('WHITEBOOKS_CLIENT_ID'),
    clientSecret: getRequiredEnv('WHITEBOOKS_CLIENT_SECRET'),
    gstin: getRequiredEnv('WHITEBOOKS_GSTIN'),
  };
}

function authHeaders(authToken = null) {
  const c = cfg();
  const headers = {
    username: c.username,
    ip_address: c.ipAddress,
    client_id: c.clientId,
    client_secret: c.clientSecret,
    gstin: c.gstin,
  };
  if (authToken) headers['auth-token'] = authToken;
  return headers;
}

function isAuthSuccess(data) {
  const code = String(data?.status_cd ?? '').toLowerCase();
  const desc = String(data?.status_desc ?? '').toLowerCase();
  return code === '1' || code === 'success' || code === 'sucess' || desc.includes('succeeds') || desc.includes('success');
}

function hasNonEmptyErrorDetails(data) {
  const ed = data?.ErrorDetails || data?.errorDetails;
  if (!Array.isArray(ed) || !ed.length) return false;
  return ed.some((e) => e && (e.ErrorMessage || e.message || e.ErrorCode));
}

function looksLikeStatusDescErrorJson(data) {
  const s = String(data?.status_desc ?? '').trim();
  return s.startsWith('[') && s.includes('ErrorCode');
}

function normalizeNicIrn(v) {
  if (v == null) return null;
  const s = String(v).trim();
  if (!s || /\s/.test(s)) return null;
  if (s.toUpperCase().startsWith('MOCK-IRN-')) return null;
  // NIC IRN is typically 64 chars; allow URL/base64-safe characters (providers vary slightly).
  if (s.length < 8 || s.length > 128) return null;
  if (!/^[\w\-+/=]+$/.test(s)) return null;
  return s;
}

function isProviderSuccess(data) {
  if (hasNonEmptyErrorDetails(data)) return false;
  if (looksLikeStatusDescErrorJson(data)) return false;
  if (normalizeNicIrn(pickRawIrnFromWhitebooks(data))) return true;
  const gstnData = data?.data;
  if (
    gstnData &&
    typeof gstnData === 'object' &&
    (gstnData.LegalName != null || gstnData.TradeName != null || gstnData.StateCode != null)
  ) {
    return true;
  }
  const code = String(data?.status_cd ?? '').trim().toLowerCase();
  if (code === '0' || code === '2' || code === 'error' || code === 'e') return false;
  if (code === '1') return true;
  const desc = String(data?.status_desc ?? '').toLowerCase();
  if (desc && (desc.includes('token generated') || desc.includes('authentication successful'))) return true;
  return code === 'success' || code === 'sucess' || desc.includes('succeeds');
}

function extractProviderErrors(data) {
  const list = data?.ErrorDetails || data?.errorDetails || data?.errors || data?.Error || [];
  if (!Array.isArray(list)) return [];
  return list
    .map((e) => e?.ErrorMessage || e?.message || e?.error || JSON.stringify(e))
    .filter(Boolean);
}

async function authenticate() {
  const c = cfg();
  const url = `${c.baseUrl}/einvoice/authenticate?email=${encodeURIComponent(c.email)}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      ...authHeaders(),
      password: c.password,
      accept: '*/*',
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !isAuthSuccess(data)) {
    throw new HttpError(
      502,
      data?.status_desc || data?.message || `Whitebooks authentication failed (${res.status}).`,
      { providerResponse: data }
    );
  }
  const token = data?.data?.AuthToken || data?.AuthToken || data?.token;
  if (!token) {
    throw new HttpError(502, 'Whitebooks authentication succeeded, but AuthToken missing.', {
      providerResponse: data,
    });
  }
  return token;
}

function deepFind(obj, keys) {
  if (!obj || typeof obj !== 'object') return undefined;
  const target = keys.map((k) => k.toLowerCase());
  const stack = [obj];
  while (stack.length) {
    const cur = stack.pop();
    if (!cur || typeof cur !== 'object') continue;
    for (const [k, v] of Object.entries(cur)) {
      if (target.includes(k.toLowerCase())) return v;
      if (v && typeof v === 'object') stack.push(v);
    }
  }
  return undefined;
}

/** Prefer documented paths (root / data / Data) before DFS — avoids wrong `Irn` inside nested error payloads. */
function pickRawIrnFromWhitebooks(data) {
  if (!data || typeof data !== 'object') return null;
  const tryVals = [
    data.irn,
    data.Irn,
    data.IRN,
    data.data?.Irn,
    data.data?.IRN,
    data.data?.irn,
    data.Data?.Irn,
    data.Data?.IRN,
    Array.isArray(data.data) ? data.data[0]?.Irn : undefined,
    Array.isArray(data.data) ? data.data[0]?.IRN : undefined,
  ];
  for (const v of tryVals) {
    if (v != null && String(v).trim() !== '') return v;
  }
  return deepFind(data, ['Irn', 'IRN', 'irn']) || null;
}

function pickAckNoFromWhitebooks(data) {
  if (!data || typeof data !== 'object') return null;
  const tryVals = [
    data.AckNo,
    data.ackNo,
    data.ack_no,
    data.data?.AckNo,
    data.data?.ackNo,
    data.data?.ack_no,
    data.Data?.AckNo,
    Array.isArray(data.data) ? data.data[0]?.AckNo : undefined,
  ];
  for (const v of tryVals) {
    if (v != null && String(v).trim() !== '') return v;
  }
  return deepFind(data, ['AckNo', 'ackNo', 'ack_no']) || null;
}

function pickAckDtFromWhitebooks(data) {
  if (!data || typeof data !== 'object') return null;
  const tryVals = [
    data.AckDt,
    data.ackDt,
    data.ack_dt,
    data.data?.AckDt,
    data.data?.ackDt,
    data.data?.ack_dt,
    data.Data?.AckDt,
    Array.isArray(data.data) ? data.data[0]?.AckDt : undefined,
  ];
  for (const v of tryVals) {
    if (v != null && String(v).trim() !== '') return v;
  }
  return deepFind(data, ['AckDt', 'ackDt', 'ack_dt']) || null;
}

function mapGenerateResponse(data) {
  const rawIrn = pickRawIrnFromWhitebooks(data);
  const irn = normalizeNicIrn(rawIrn);
  const ackNo = pickAckNoFromWhitebooks(data);
  const ackDt = pickAckDtFromWhitebooks(data);
  const signedInvoice = deepFind(data, ['SignedInvoice', 'signedInvoice']) || null;
  const rawSignedQr = findSignedQrCode(data);
  return { irn, ackNo, ackDt, signedInvoice, rawSignedQr };
}

function normalizeStateCode(v) {
  if (v == null) return undefined;
  const s = String(v).trim();
  if (!s) return undefined;
  return s.padStart(2, '0');
}

function normalizePin(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return undefined;
  const pin = Math.trunc(n);
  if (pin < 100000 || pin > 999999) return undefined;
  return pin;
}

const STATE_DEFAULT_PIN = {
  '01': 190001, '02': 171001, '03': 141001, '04': 134109, '06': 122001, '07': 110001,
  '08': 302001, '09': 226001, '10': 800001, '11': 190001, '12': 791001, '13': 797001,
  '14': 795001, '15': 796001, '16': 799001, '17': 793001, '18': 781001, '19': 700001,
  '20': 834001, '21': 751001, '22': 492001, '23': 462001, '24': 391740, '26': 396230,
  '27': 400001, '29': 562001, '30': 682001, '33': 600001, '36': 500001, '37': 520001,
};

const STATE_PIN_RANGES = {
  '01': [190001, 194999], '02': [171001, 177999], '03': [140001, 152999], '04': [160001, 160999],
  '06': [121001, 136999], '07': [110001, 110999], '08': [301001, 345999], '09': [201001, 285999],
  '10': [800001, 854999], '11': [737101, 737199], '12': [790001, 792999], '13': [797001, 798999],
  '14': [795001, 795999], '15': [796001, 796999], '16': [799001, 799999], '17': [793001, 794999],
  '18': [781001, 788999], '19': [700001, 743999], '20': [814101, 835999], '21': [751001, 769999],
  '22': [490001, 497999], '23': [450001, 488999], '24': [360001, 396999], '26': [396001, 396999],
  '27': [400001, 445999], '29': [560000 + 1, 591999], '30': [670001, 695999], '33': [600001, 643999],
  '36': [500001, 509999], '37': [500001, 535999],
};

function resolveFallbackBuyerPin(stateCode) {
  const sc = normalizeStateCode(stateCode);
  if (sc) {
    const stateSpecific = normalizePin(process.env[`WHITEBOOKS_FALLBACK_BUYER_PIN_STATE_${sc}`]);
    if (stateSpecific) return stateSpecific;
    if (STATE_DEFAULT_PIN[sc]) return STATE_DEFAULT_PIN[sc];
  }
  return normalizePin(process.env.WHITEBOOKS_FALLBACK_BUYER_PIN) || 391740;
}

function resolveStatePinnedBuyerPin(stateCode, preferredPin) {
  const sc = normalizeStateCode(stateCode);
  const stateFallback = resolveFallbackBuyerPin(sc);
  // For IRN generation stability, always pin by buyer GSTIN state.
  // This avoids repeated NIC 3039 state/pincode mismatch errors from stale form data.
  if (sc) return stateFallback;
  return normalizePin(preferredPin) || stateFallback;
}

function pinMatchesState(pin, stateCode) {
  const sc = normalizeStateCode(stateCode);
  const p = normalizePin(pin);
  if (!sc || !p) return false;
  const range = STATE_PIN_RANGES[sc];
  if (!range) return true;
  return p >= range[0] && p <= range[1];
}

function parseStatusDescErrors(statusDesc) {
  if (!statusDesc || typeof statusDesc !== 'string') return [];
  const s = statusDesc.trim();
  if (!s.startsWith('[')) return [];
  try {
    const arr = JSON.parse(s);
    if (!Array.isArray(arr)) return [];
    return arr
      .map((e) => e?.ErrorMessage || e?.message || '')
      .filter(Boolean);
  } catch {
    return [];
  }
}

function extractErrorCodes(data) {
  const parsed = parseStatusDescErrors(data?.status_desc);
  const codes = [];
  if (Array.isArray(parsed) && parsed.length) {
    try {
      const arr = JSON.parse(String(data?.status_desc || '[]'));
      if (Array.isArray(arr)) {
        arr.forEach((e) => {
          if (e?.ErrorCode) codes.push(String(e.ErrorCode));
        });
      }
    } catch {
      // ignore
    }
  }
  const direct = data?.ErrorDetails || data?.errorDetails || [];
  if (Array.isArray(direct)) {
    direct.forEach((e) => {
      if (e?.ErrorCode) codes.push(String(e.ErrorCode));
    });
  }
  return Array.from(new Set(codes));
}

function pinFromText(...parts) {
  const joined = parts
    .filter(Boolean)
    .map((p) => String(p))
    .join(' ');
  const match = joined.match(/\b\d{6}\b/);
  return match ? normalizePin(match[0]) : undefined;
}

function requiresBuyerEnrichment(payload) {
  const buyer = payload?.BuyerDtls || {};
  const gstin = String(buyer?.Gstin || '').trim().toUpperCase();
  if (!gstin || gstin === 'URP') return false;
  const pin = normalizePin(buyer?.Pin);
  return !pin || pin === 999999;
}

async function fetchGstinDetails(token, gstin) {
  const c = cfg();
  const url = `${c.baseUrl}/einvoice/type/GSTNDETAILS/version/V1_03?param1=${encodeURIComponent(
    gstin
  )}&email=${encodeURIComponent(c.email)}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      ...authHeaders(token),
      accept: '*/*',
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !isProviderSuccess(data)) {
    throw new Error(data?.status_desc || data?.message || `GSTNDETAILS failed (${res.status}).`);
  }
  const details = data?.data || {};
  return {
    legalName: details?.LegalName || details?.TradeName || undefined,
    tradeName: details?.TradeName || details?.LegalName || undefined,
    addr1: [details?.AddrBno, details?.AddrBnm].filter(Boolean).join(' ').trim() || undefined,
    addr2: details?.AddrSt || undefined,
    loc: details?.AddrLoc || undefined,
    pin: normalizePin(details?.AddrPncd),
    stcd: normalizeStateCode(details?.StateCode),
  };
}

async function enrichPayloadForB2B(payload, token) {
  if (!requiresBuyerEnrichment(payload)) return payload;
  const safe = JSON.parse(JSON.stringify(payload));
  const buyer = safe.BuyerDtls || {};
  const gstin = String(buyer?.Gstin || '').trim().toUpperCase();
  const gstinState = gstin && gstin !== 'URP' ? normalizeStateCode(gstin.slice(0, 2)) : undefined;
  const buyerState = gstinState || normalizeStateCode(buyer?.Stcd);
  let details = {};
  try {
    details = await fetchGstinDetails(token, gstin);
  } catch {
    // keep proceeding with available buyer payload + fallbacks
    details = {};
  }
  const computedPin =
    normalizePin(buyer?.Pin) ||
    details.pin ||
    pinFromText(buyer?.Addr1, buyer?.Addr2, buyer?.Loc);
  safe.BuyerDtls = {
    ...buyer,
    LglNm: buyer?.LglNm || details.legalName || buyer?.TrdNm || 'Buyer',
    TrdNm: buyer?.TrdNm || details.tradeName || buyer?.LglNm || undefined,
    Addr1: buyer?.Addr1 || details.addr1 || 'Address not available',
    Addr2: buyer?.Addr2 || details.addr2 || undefined,
    Loc: buyer?.Loc || details.loc || undefined,
    Pin: computedPin,
    // For B2B, state must match GSTIN state to avoid ErrorCode 2265.
    Stcd: buyerState || details.stcd,
    Pos: buyerState || details.stcd,
  };
  return safe;
}

function normalizeBuyerForB2B(payload, sellerGstin) {
  const safe = payload || {};
  const buyer = safe.BuyerDtls || {};
  const buyerGstin = String(buyer?.Gstin || '').trim().toUpperCase();
  const seller = String(sellerGstin || '').trim().toUpperCase();
  if (!buyerGstin || buyerGstin === 'URP') return safe;
  const buyerState = normalizeStateCode(buyerGstin.slice(0, 2)) || normalizeStateCode(buyer?.Stcd);
  const textPin = pinFromText(buyer?.Addr1, buyer?.Addr2, buyer?.Loc);
  const pin = normalizePin(buyer?.Pin) || textPin;
  safe.BuyerDtls = {
    ...buyer,
    Gstin: buyerGstin,
    Stcd: buyerState || buyer?.Stcd,
    Pos: buyerState || buyer?.Pos,
    Pin: pin,
  };
  return safe;
}

function buildSupabaseEnvWarning(projectRef, serviceRoleOk, diagnosis = null) {
  // Retired staging DB: any host still on xjzhlbpgnpcmbdlufhwo must switch to production.
  if (projectRef === STAGING_SUPABASE_PROJECT_REF) {
    return (
      'API is still on the retired staging Supabase project. ' +
      `Set production SUPABASE_URL (${PRODUCTION_SUPABASE_PROJECT_REF}) and matching service_role key, then restart.`
    );
  }

  if (isStagingErpEnv()) {
    if (projectRef === PRODUCTION_SUPABASE_PROJECT_REF) {
      return 'Staging API is pointed at the production database. Point it at the staging Supabase project and restart.';
    }
    return null;
  }

  // Production / default — after auto-pin these should be rare; keep for ops logs/health only.
  if (!serviceRoleOk) {
    if (diagnosis === 'project_mismatch') {
      return (
        'Attendance sync API SUPABASE_SERVICE_ROLE_KEY is from a different Supabase project than SUPABASE_URL. ' +
        `Use the service_role key for ${projectRef || PRODUCTION_SUPABASE_PROJECT_REF} in production .env.server, then restart the API.`
      );
    }
    if (diagnosis === 'not_service_role') {
      return (
        'Attendance sync API SUPABASE_SERVICE_ROLE_KEY is not a service_role key (anon/publishable keys are rejected). ' +
        'Paste the service_role secret from Supabase → Project Settings → API into .env.server, then restart.'
      );
    }
    return (
      'Attendance sync API is missing a valid SUPABASE_SERVICE_ROLE_KEY matching SUPABASE_URL. ' +
      'Fix production .env.server and restart the API.'
    );
  }
  return null;
}

app.get('/api/health', (_req, res) => {
  const supabaseUrl = getSupabaseUrlForServer();
  const rawServiceRoleKey = getRawSupabaseServiceRoleKey();
  const serviceRoleKey = getSupabaseServiceRoleKeyForServer();
  const anonKey = getSupabaseAnonKeyForServer();
  const projectRef = getSupabaseProjectRefFromUrl(supabaseUrl);
  const erpEnv = String(process.env.ERP_ENV || '').toLowerCase() || null;
  const serviceRoleDiagnosis = diagnoseServiceRoleKey(supabaseUrl, rawServiceRoleKey);
  const serviceRoleOk = serviceRoleDiagnosis === 'ok' && Boolean(serviceRoleKey);
  const projectMismatchWarning = buildSupabaseEnvWarning(
    projectRef,
    serviceRoleOk,
    serviceRoleDiagnosis
  );
  // Always expose non-secret readiness flags (needed to debug prod vs local auth mismatches).
  const r2Configured = Boolean(
    String(process.env.R2_ENDPOINT || '').trim() &&
      String(process.env.R2_ACCESS_KEY_ID || '').trim() &&
      String(process.env.R2_SECRET_ACCESS_KEY || '').trim()
  );
  const body = {
    ok: true,
    service: 'indus-erp-api',
    erp_env: erpEnv,
    supabase_project: projectRef || null,
    supabase_url: supabaseUrl ? 'set' : 'missing',
    service_role_key: serviceRoleOk ? 'ok' : 'missing_or_invalid',
    service_role_diagnosis: serviceRoleDiagnosis,
    service_role_source:
      _envSourceMap['SUPABASE_SERVICE_ROLE_KEY'] ||
      _envSourceMap['SUPABASE_SERVICE_KEY'] ||
      _envSourceMap['SERVICE_ROLE_KEY'] ||
      null,
    anon_key: anonKey ? 'set' : 'missing',
    r2_configured: r2Configured,
    warning: projectMismatchWarning,
  };
  if (IS_PRODUCTION) {
    return res.json({
      ok: true,
      service: body.service,
      erp_env: body.erp_env,
      supabase_project: body.supabase_project,
      service_role_key: body.service_role_key,
      service_role_diagnosis: body.service_role_diagnosis,
      service_role_source: body.service_role_source,
      r2_configured: body.r2_configured,
      warning: body.warning,
    });
  }
  return res.json(body);
});

/** User Management profile save — service role on server; avoids edge JWT / RLS issues in local dev. */
app.post('/api/admin/update-profile', async (req, res) => {
  try {
    const authHeader = req.headers.authorization || '';
    const jwt = authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : '';
    if (!jwt) return res.status(401).json({ error: 'Missing Authorization Bearer token' });

    const supabaseUrl = getSupabaseUrlForServer();
    const serviceRoleKey = getSupabaseServiceRoleKeyForServer();
    const anonKey = getSupabaseAnonKeyForServer();
    if (!supabaseUrl || !serviceRoleKey) {
      return res.status(500).json({
        error: 'Server missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY (.env.server)',
      });
    }

    const result = await adminUpdateProfile(req.body, jwt, supabaseUrl, serviceRoleKey, anonKey);
    return res.json(result);
  } catch (err) {
    const status = Number(err?.status) || 500;
    if (status >= 500) {
      // eslint-disable-next-line no-console
      console.error('[api/admin/update-profile]', err?.message || err);
    }
    return res.status(status).json({
      error: err?.message || String(err),
      hint: err?.hint ?? null,
      version: err?.version ?? 'server-api-5',
    });
  }
});

/** User Management create user — service role on server; avoids edge JWT / RLS issues in local dev. */
app.post('/api/admin/create-user', async (req, res) => {
  try {
    const authHeader = req.headers.authorization || '';
    const jwt = authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : '';
    if (!jwt) return res.status(401).json({ error: 'Missing Authorization Bearer token' });

    const supabaseUrl = getSupabaseUrlForServer();
    const serviceRoleKey = getSupabaseServiceRoleKeyForServer();
    const anonKey = getSupabaseAnonKeyForServer();
    if (!supabaseUrl || !serviceRoleKey) {
      return res.status(500).json({
        error: 'Server missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY (.env.server)',
      });
    }

    const result = await adminCreateUser(req.body, jwt, supabaseUrl, serviceRoleKey, anonKey);
    return res.json(result);
  } catch (err) {
    const status = Number(err?.status) || 500;
    if (status >= 500) {
      // eslint-disable-next-line no-console
      console.error('[api/admin/create-user]', err?.message || err);
    }
    return res.status(status).json({
      ok: false,
      error: err?.message || String(err),
      hint: err?.hint ?? null,
      version: err?.version ?? 'server-create-2',
    });
  }
});

/** User Management — Super Admin sets Auth password only (no profile changes). */
app.post('/api/admin/reset-user-password', async (req, res) => {
  try {
    const authHeader = req.headers.authorization || '';
    const jwt = authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : '';
    if (!jwt) return res.status(401).json({ error: 'Missing Authorization Bearer token' });

    const supabaseUrl = getSupabaseUrlForServer();
    const serviceRoleKey = getSupabaseServiceRoleKeyForServer();
    const anonKey = getSupabaseAnonKeyForServer();
    if (!supabaseUrl || !serviceRoleKey) {
      return res.status(500).json({
        error: 'Server missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY (.env.server)',
      });
    }

    // Strip password from body before any logging of req body elsewhere.
    const userId = req.body?.userId ?? req.body?.id;
    const password = req.body?.password;
    const result = await adminResetUserPassword(
      { userId, password },
      jwt,
      supabaseUrl,
      serviceRoleKey,
      anonKey
    );
    return res.json(result);
  } catch (err) {
    const status = Number(err?.status) || 500;
    if (status >= 500) {
      // eslint-disable-next-line no-console
      console.error('[api/admin/reset-user-password]', err?.message || err);
    }
    return res.status(status).json({
      ok: false,
      error: err?.message || String(err),
      version: err?.version ?? 'server-reset-password-1',
    });
  }
});

/** HR People Management — create a login for a site employee. */
app.post('/api/hr/create-site-login', async (req, res) => {
  try {
    const authHeader = req.headers.authorization || '';
    const jwt = authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : '';
    if (!jwt) return res.status(401).json({ ok: false, error: 'Missing Authorization Bearer token' });

    const supabaseUrl = getSupabaseUrlForServer();
    const serviceRoleKey = getSupabaseServiceRoleKeyForServer();
    const anonKey = getSupabaseAnonKeyForServer();
    if (!supabaseUrl || !serviceRoleKey) {
      return res.status(500).json({
        ok: false,
        error: 'Server missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY (.env.server)',
      });
    }

    const result = await hrCreateSiteLogin(req.body, jwt, supabaseUrl, serviceRoleKey, anonKey);
    return res.json(result);
  } catch (err) {
    const status = Number(err?.status) || 500;
    if (status >= 500) {
      // eslint-disable-next-line no-console
      console.error('[api/hr/create-site-login]', err?.message || err);
    }
    return res.status(status).json({ ok: false, error: err?.message || String(err), version: err?.version });
  }
});

/** User Management bulk create — reuses adminCreateUser per row. */
app.post('/api/admin/bulk-create-users', async (req, res) => {
  try {
    const authHeader = req.headers.authorization || '';
    const jwt = authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : '';
    if (!jwt) return res.status(401).json({ error: 'Missing Authorization Bearer token' });

    const supabaseUrl = getSupabaseUrlForServer();
    const serviceRoleKey = getSupabaseServiceRoleKeyForServer();
    const anonKey = getSupabaseAnonKeyForServer();
    if (!supabaseUrl || !serviceRoleKey) {
      return res.status(500).json({
        error: 'Server missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY (.env.server)',
      });
    }

    const result = await adminBulkCreateUsers(req.body, jwt, supabaseUrl, serviceRoleKey, anonKey);
    return res.json(result);
  } catch (err) {
    const status = Number(err?.status) || 500;
    if (status >= 500) {
      // eslint-disable-next-line no-console
      console.error('[api/admin/bulk-create-users]', err?.message || err);
    }
    return res.status(status).json({
      ok: false,
      error: err?.message || String(err),
      version: err?.version ?? 'server-bulk-create-1',
    });
  }
});

/** User Management bulk delete — auth + profiles cleanup per row. */
app.post('/api/admin/bulk-delete-users', async (req, res) => {
  try {
    const authHeader = req.headers.authorization || '';
    const jwt = authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : '';
    if (!jwt) return res.status(401).json({ error: 'Missing Authorization Bearer token' });

    const supabaseUrl = getSupabaseUrlForServer();
    const serviceRoleKey = getSupabaseServiceRoleKeyForServer();
    const anonKey = getSupabaseAnonKeyForServer();
    if (!supabaseUrl || !serviceRoleKey) {
      return res.status(500).json({
        error: 'Server missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY (.env.server)',
      });
    }

    const result = await adminBulkDeleteUsers(req.body, jwt, supabaseUrl, serviceRoleKey, anonKey);
    return res.json(result);
  } catch (err) {
    const status = Number(err?.status) || 500;
    if (status >= 500) {
      // eslint-disable-next-line no-console
      console.error('[api/admin/bulk-delete-users]', err?.message || err);
    }
    return res.status(status).json({
      ok: false,
      error: err?.message || String(err),
      version: err?.version ?? 'server-bulk-delete-1',
    });
  }
});

app.get('/api/debug/invoice/:id', requireAdmin, (req, res) => {
  if (IS_PRODUCTION) {
    return res.status(404).json({ message: 'Not found.' });
  }
  const id = String(req.params.id || '').trim();
  const snap = id ? debugInvoiceSnapshots.get(id) : null;
  if (!snap) {
    return res.status(404).json({
      message: 'No debug snapshot found for this id. Generate e-invoice for this invoice id first.',
      id,
    });
  }
  return res.json(snap);
});

app.get('/api/hr/site-attendance/status', requireHrOrAdmin, async (_req, res) => {
  try {
    const supabase = getSupabaseServiceClient(getSupabaseUrlForServer, getSupabaseServiceRoleKeyForServer);
    const tables = [
      'sites',
      'people',
      'site_assignments',
      'attendance',
      'designation_master',
      'site_designations',
      'site_supervisors',
      'hr_managers',
      'site_hr_managers',
      'summary_remarks',
      'site_grid_placements',
    ];
    const results = [];
    for (const table of tables) {
      const { count, error } = await supabase.from(table).select('id', { count: 'exact', head: true });
      results.push({
        table,
        ok: !error,
        count: error ? null : count ?? 0,
        error: error?.message || null,
      });
    }
    return res.json({
      ok: results.every((r) => r.ok),
      project: getSupabaseProjectRefFromUrl(getSupabaseUrlForServer()),
      tables: results,
    });
  } catch (err) {
    const status = Number(err?.status) || 500;
    return res.status(status).json({
      ok: false,
      message: err?.message || 'Unable to check site attendance tables.',
    });
  }
});

app.get('/api/admin/attendance/status', async (_req, res) => {
  try {
    const c = etimeCfg(getRequiredEnv);
    const cron = getAttendanceSyncCronStatus();
    let syncState = null;
    try {
      const supabase = getSupabaseServiceClient(
        getSupabaseUrlForServer,
        getSupabaseServiceRoleKeyForServer
      );
      syncState = await readSyncState(supabase);
    } catch (stateErr) {
      // eslint-disable-next-line no-console
      console.warn('[attendance/status] sync state unavailable:', stateErr?.message || stateErr);
    }
    res.json({
      ok: true,
      service: 'eTimeOffice',
      etimeConfigured: true,
      baseUrl: c.baseUrl,
      punchEndpoint: c.punchEndpoint,
      mergeEndpoints: c.mergeEndpoints,
      fallbackEndpoints: uniqueEtimePunchEndpoints(c.punchEndpoint).filter((e) => e !== c.punchEndpoint),
      timeoutMs: c.timeoutMs,
      syncOverlapHours: c.overlapHours,
      syncLookbackDays: c.lookbackDays,
      syncTimezone: c.syncTimezone,
      cronEnabled: cron.enabled,
      autoSync: {
        enabled: cron.enabled,
        mode: cron.mode,
        schedule: cron.schedule,
        timezone: cron.timezone || c.syncTimezone,
        nextHint: cron.nextHint,
        inFlight: cron.inFlight,
        lastCronSlotKey: cron.lastCronSlotKey,
        lastSuccessfulAt: syncState?.last_sync_ended_at || null,
        lastStartedAt: syncState?.last_sync_started_at || null,
        lastError: syncState?.last_sync_error || null,
        lastRange:
          syncState?.last_sync_from_date && syncState?.last_sync_to_date
            ? { from: syncState.last_sync_from_date, to: syncState.last_sync_to_date }
            : null,
        lastRecordCount: syncState?.last_sync_record_count ?? null,
        lastApiCount: syncState?.last_sync_api_count ?? null,
      },
    });
  } catch (err) {
    const status = Number(err?.status) || 500;
    res.status(status).json({
      ok: false,
      etimeConfigured: false,
      message: err?.message || 'eTimeOffice is not configured on the server.',
    });
  }
});

app.get('/api/admin/leave-requests', requireHrOrAdmin, async (req, res) => {
  try {
    const payload = await fetchAllLeaveInboxTables({
      getSupabaseUrl: getSupabaseUrlForServer,
      getServiceKey: getSupabaseServiceRoleKeyForServer,
      // Optional ?from=YYYY-MM-DD&to=YYYY-MM-DD (register overlay). Without it: full inbox.
      range: parseLeaveOverlapRange(req.query?.from, req.query?.to),
    });
    res.json({
      ok: true,
      lmsRows: payload.lmsRows,
      adminRows: payload.adminRows,
      warnings: payload.warnings,
      counts: {
        leave_requests: payload.lmsRows.length,
        admin_leave_requests: payload.adminRows.length,
      },
    });
  } catch (err) {
    const status = Number(err?.status) || 500;
    // eslint-disable-next-line no-console
    console.error('[leave-requests]', status, err?.message || err);
    res.status(status).json({
      ok: false,
      message: err?.message || 'Failed to load leave requests.',
      details: err?.details || null,
    });
  }
});

app.get('/api/admin/tour-requests', requireHrOrAdmin, async (req, res) => {
  try {
    const payload = await fetchAllTourInboxTables({
      getSupabaseUrl: getSupabaseUrlForServer,
      getServiceKey: getSupabaseServiceRoleKeyForServer,
    });
    res.json({
      ok: true,
      lmsRows: payload.lmsRows,
      adminRows: payload.adminRows,
      warnings: payload.warnings,
      counts: {
        tour_requests: payload.lmsRows.length,
        admin_tour_requests: payload.adminRows.length,
      },
    });
  } catch (err) {
    const status = Number(err?.status) || 500;
    // eslint-disable-next-line no-console
    console.error('[tour-requests]', status, err?.message || err);
    res.status(status).json({
      ok: false,
      message: err?.message || 'Failed to load tour requests.',
      details: err?.details || null,
    });
  }
});

app.get('/api/admin/wfh-requests', requireHrOrAdmin, async (req, res) => {
  try {
    const payload = await fetchAllWfhInboxTables({
      getSupabaseUrl: getSupabaseUrlForServer,
      getServiceKey: getSupabaseServiceRoleKeyForServer,
    });
    res.json({
      ok: true,
      rows: payload.rows,
      warnings: payload.warnings,
      counts: {
        wfh_requests: payload.rows.length,
      },
    });
  } catch (err) {
    const status = Number(err?.status) || 500;
    // eslint-disable-next-line no-console
    console.error('[wfh-requests]', status, err?.message || err);
    res.status(status).json({
      ok: false,
      message: err?.message || 'Failed to load WFH requests.',
      details: err?.details || null,
    });
  }
});

app.get('/api/admin/attendance/punches', requireAttendanceAdmin, async (req, res) => {
  try {
    const c = etimeCfg(getRequiredEnv);
    const empCode = String(req.query.empCode || req.query.Empcode || 'ALL').trim() || 'ALL';
    const fromIso = String(req.query.fromDate || req.query.FromDate || '').trim();
    const toIso = String(req.query.toDate || req.query.ToDate || '').trim();
    // Admin Sync UI defaults to persist=1 so the browser never bulk-upserts punches.
    const persistRaw = String(req.query.persist ?? '1').trim().toLowerCase();
    const persist = persistRaw !== '0' && persistRaw !== 'false' && persistRaw !== 'no';

    let records;
    let endpointsUsed;
    let fromDate;
    let toDate;

    if (/^\d{4}-\d{2}-\d{2}$/.test(fromIso) && /^\d{4}-\d{2}-\d{2}$/.test(toIso)) {
      const fetchResult = await fetchEtimePunchesForIsoRange(c, empCode, fromIso, toIso);
      records = fetchResult.records;
      endpointsUsed = fetchResult.endpointsUsed;
      fromDate = fromIso;
      toDate = toIso;
    } else {
      fromDate = normalizeEtimeDate(fromIso || '2024-01-01', false);
      toDate = normalizeEtimeDate(toIso || '2026-05-12', true);
      const result = await fetchEtimePunchDataMerged(c, empCode, fromDate, toDate);
      if (!result.providerRes?.ok) {
        const providerStatus = Number(result.providerRes?.status) || 502;
        return res.status(providerStatus >= 500 ? 502 : providerStatus).json({
          message:
            result.providerData?.Msg ||
            result.providerData?.Message ||
            result.providerData?.message ||
            `eTimeOffice attendance fetch failed (${providerStatus}).`,
          providerStatus,
        });
      }
      records = result.records || [];
      endpointsUsed = result.endpointsUsed || [result.endpoint];
    }

    let syncedCount = 0;
    let skippedNoDateOrEmp = 0;
    let dedupeCollisions = 0;
    let removedCount = 0;
    if (persist) {
      const dbRows = (records || []).map((record, index) => mapApiPunchToDbRow(record, index));
      const rowsToStore = dbRows.filter((row) => row.punch_date && row.employee_code);
      skippedNoDateOrEmp = dbRows.length - rowsToStore.length;
      if (rowsToStore.length) {
        const supabase = getSupabaseServiceClient(
          getSupabaseUrlForServer,
          getSupabaseServiceRoleKeyForServer
        );
        const upsertResult = await persistPunchSnapshot(supabase, rowsToStore, {
          fromDate,
          toDate,
          empCode,
        });
        syncedCount = upsertResult.upserted;
        dedupeCollisions = upsertResult.collisionCount;
        removedCount = upsertResult.removed || 0;
      }
    }

    res.json({
      ok: true,
      source: 'eTimeOffice',
      providerEndpoints: endpointsUsed,
      empCode,
      fromDate,
      toDate,
      count: records.length,
      persisted: persist,
      syncedCount,
      removed: removedCount,
      skippedNoDateOrEmp,
      dedupeCollisions,
      message: persist
        ? syncedCount
          ? `${syncedCount} punch row(s) updated (${fromDate} → ${toDate})${removedCount ? `, ${removedCount} outdated row(s) removed` : ''}.`
          : 'No punch rows with a valid date and employee code to store.'
        : undefined,
      // Avoid shipping huge payloads back to the browser when already persisted.
      records: persist ? [] : records,
    });
  } catch (err) {
    const status = Number(err?.status) || 500;
    // eslint-disable-next-line no-console
    console.error('[attendance/punches]', status, err?.message || err);
    res.status(status).json({
      message: err?.message || 'Failed to fetch eTimeOffice attendance.',
      providerStatus: err?.details?.providerStatus,
    });
  }
});

app.post('/api/admin/attendance/sync', requireAttendanceAdmin, async (req, res) => {
  try {
    const secret = String(process.env.ETIME_SYNC_SECRET || '').trim();
    if (!secret) {
      return res.status(503).json({ message: 'Attendance sync is not configured (ETIME_SYNC_SECRET missing).' });
    }
    const provided = String(req.headers['x-etime-sync-secret'] || req.body?.secret || '').trim();
    if (provided !== secret) {
      return res.status(401).json({ message: 'Invalid attendance sync secret.' });
    }

    const empCode = String(req.body?.empCode || req.query?.empCode || 'ALL').trim() || 'ALL';
    const fromDate = String(req.body?.fromDate || req.query?.fromDate || '').trim() || null;
    const toDate = String(req.body?.toDate || req.query?.toDate || '').trim() || null;

    const summary = await runAttendanceOverlapSyncExclusive({
      getRequiredEnv,
      getSupabaseUrl: getSupabaseUrlForServer,
      getServiceKey: getSupabaseServiceRoleKeyForServer,
      empCode,
      fromDate,
      toDate,
    });
    if (summary?.skipped) {
      return res.status(409).json({
        ok: false,
        skipped: true,
        message: 'An attendance sync is already running. Try again shortly.',
      });
    }

    res.json(summary);
  } catch (err) {
    const status = Number(err?.status) || 500;
    res.status(status).json({
      message: err?.message || 'Attendance sync failed.',
      details: err?.details || null,
      partialUpserted: err?.partialUpserted ?? null,
    });
  }
});

async function handleUsbDscCertificates(req, res) {
  try {
    const pin = typeof req.body?.pin === 'string' ? req.body.pin : '';
    const result = await listUsbDscCertificatesFromWindows({ pin });
    res.json({
      certificates: result.certificates || [],
      readers: result.readers || [],
      usbIssues: result.usbIssues || [],
      pcscStatus: result.pcscStatus || '',
      warning: result.warning || '',
    });
  } catch (err) {
    console.error('[dsc] usb-certificates failed', err);
    res.json({
      message: err?.message || 'Could not list USB DSC certificates.',
      certificates: [],
      readers: [],
      usbIssues: [],
      pcscStatus: 'error',
    });
  }
}

app.get('/api/billing/dsc/usb-certificates', einvoiceRateLimit, requireBillingAccess, handleUsbDscCertificates);
app.post('/api/billing/dsc/usb-certificates', einvoiceRateLimit, requireBillingAccess, handleUsbDscCertificates);

app.get('/api/crm-outreach/sender-access', requireCrmOutreachAccess, (req, res) => {
  return res.json({
    personalSenders: personalSenderMailboxes(),
    restrictedSenders: restrictedSenderMailboxes(userEmailsFromRequest(req)),
  });
});

app.post('/api/crm-outreach/send-campaign', requireCrmOutreachAccess, async (req, res) => {
  try {
    const supabaseAdmin = getSupabaseServiceClient(
      getSupabaseUrlForServer,
      getSupabaseServiceRoleKeyForServer
    );
    const result = await sendCrmOutreachCampaign({
      supabaseAdmin,
      userId: req.user?.id,
      subject: req.body?.subject,
      bodyTemplate: req.body?.bodyTemplate,
      senderMailboxId: req.body?.senderMailboxId,
      senderMail: req.body?.senderMail,
      templateId: req.body?.templateId,
      templateName: req.body?.templateName,
      recipientClientIds: req.body?.recipientClientIds,
      previewSample: req.body?.previewSample,
      userEmails: userEmailsFromRequest(req),
    });
    return res.json(result);
  } catch (err) {
    const status = Number(err?.status) || 400;
    return res.status(status).json({
      error: err?.message || 'Failed to send campaign.',
      message: err?.message || 'Failed to send campaign.',
    });
  }
});

function crmInHouseServiceClient() {
  return getSupabaseServiceClient(getSupabaseUrlForServer, getSupabaseServiceRoleKeyForServer);
}

function sendCrmInHouseError(res, err, fallback) {
  const status = Number(err?.status) || 400;
  if (status >= 500) console.error('[crm-outreach/inhouse]', err?.message || err);
  return res.status(status).json({
    error: err?.message || fallback,
    message: err?.message || fallback,
  });
}

app.get('/api/crm-outreach/inhouse/employees', requireCrmInHouseMailAccess, async (req, res) => {
  try {
    const result = await listInHouseEmployees({ supabaseAdmin: crmInHouseServiceClient() });
    return res.json(result);
  } catch (err) {
    return sendCrmInHouseError(res, err, 'Could not load employees.');
  }
});

app.get('/api/crm-outreach/inhouse/senders', requireCrmInHouseMailAccess, async (req, res) => {
  try {
    const senders = await listInHouseSenders({
      supabaseAdmin: crmInHouseServiceClient(),
      userEmails: userEmailsFromRequest(req),
    });
    return res.json({ senders });
  } catch (err) {
    return sendCrmInHouseError(res, err, 'Could not load sender mailboxes.');
  }
});

app.post('/api/crm-outreach/inhouse/campaigns', requireCrmInHouseMailAccess, async (req, res) => {
  try {
    const result = await startInHouseCampaign({
      supabaseAdmin: crmInHouseServiceClient(),
      userId: req.user?.id,
      subject: req.body?.subject,
      bodyTemplate: req.body?.bodyTemplate,
      templateId: req.body?.templateId,
      templateName: req.body?.templateName,
      recipientProfileIds: req.body?.recipientProfileIds,
      groupIds: req.body?.groupIds,
      senderMail: req.body?.senderMail,
      userEmails: userEmailsFromRequest(req),
    });
    return res.json(result);
  } catch (err) {
    return sendCrmInHouseError(res, err, 'Failed to start the mail.');
  }
});

app.post('/api/crm-outreach/inhouse/campaigns/:id/send-batch', requireCrmInHouseMailAccess, async (req, res) => {
  try {
    const result = await processInHouseCampaignBatch({
      supabaseAdmin: crmInHouseServiceClient(),
      userId: req.user?.id,
      campaignId: req.params.id,
    });
    return res.json(result);
  } catch (err) {
    return sendCrmInHouseError(res, err, 'Failed to send mail.');
  }
});

function sendSalaryCtcEmailError(res, err, fallback) {
  const status = Number(err?.status) || 500;
  if (status >= 500) console.error('[salary/ctc-email]', err?.message || err);
  const message = status >= 500 && !err?.status ? fallback : err?.message || fallback;
  return res.status(status).json({ error: message, message });
}

function requireCtcEmailAccess(req, res, next) {
  if (canEmailCtcDetails(req.auth)) return next();
  return res.status(403).json({ error: 'Forbidden.', message: 'You do not have access to email salary details.' });
}

app.get('/api/admin/salary/ctc-email/recipient', requireAuth, requireCtcEmailAccess, async (req, res) => {
  try {
    const { email } = await resolveCtcEmailRecipient(crmInHouseServiceClient(), req.query?.employeeId);
    return res.json({ email: email || null });
  } catch (err) {
    return sendSalaryCtcEmailError(res, err, 'Could not find the employee email.');
  }
});

app.post('/api/admin/salary/ctc-email', einvoiceRateLimit, requireAuth, requireCtcEmailAccess, async (req, res) => {
  try {
    const result = await sendCtcDetailsEmail({
      db: crmInHouseServiceClient(),
      employeeMasterId: req.body?.employeeId,
      attachments: req.body?.attachments,
      senderEmail: req.profile?.email || req.user?.email || null,
    });
    return res.json(result);
  } catch (err) {
    return sendSalaryCtcEmailError(res, err, 'Could not send the email.');
  }
});

/**
 * PO At Glance sign-off emails (security fix C3). The caller is the authenticated user only:
 * signatures, signer name, OC Number, remarks and sender mailbox are verified on the server —
 * see server/ocSignoffNotifyApi.js. Only ocId, the signed slots, event and an optional
 * senderMailboxId are read from the body.
 */
function ocSignoffNotifyHandler(department, logTag) {
  return async (req, res) => {
    try {
      const result = await notifyOcSignoffAssignees({
        db: crmInHouseServiceClient(),
        department,
        ocId: req.body?.ocId,
        signatures: req.body?.signatures,
        senderMailboxId: req.body?.senderMailboxId,
        event: req.body?.event,
        caller: {
          userId: req.user?.id || null,
          profile: req.profile || null,
          emails: userEmailsFromRequest(req),
        },
      });
      return res.json(result);
    } catch (err) {
      const status = Number(err?.status) || 500;
      if (status >= 500) console.error(logTag, err?.message || err);
      const message = err?.message || 'Could not send the sign-off notification.';
      return res.status(status).json({ error: message, message });
    }
  };
}

app.post('/api/fire-tender/oc/signoff-notify', einvoiceRateLimit, requireAuth, ocSignoffNotifyHandler('iev', '[oc/signoff-notify]'));

app.post('/api/maintenance/oc/signoff-notify', einvoiceRateLimit, requireAuth, ocSignoffNotifyHandler('maintenance', '[maintenance/oc/signoff-notify]'));

app.post('/api/employee-signature/file', requireAuth, async (req, res) => {
  try {
    const userId = String(req.body?.userId || '').trim();
    if (!userId) return res.status(400).json({ error: 'Choose the employee whose signature to open.' });
    const jwt = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const userDb = createClient(getSupabaseUrlForServer(), getSupabaseAnonKeyForServer(), {
      auth: { persistSession: false, autoRefreshToken: false },
      global: jwt ? { headers: { Authorization: `Bearer ${jwt}` } } : undefined,
    });
    const { data, error } = await userDb.rpc('employee_signature_file_for_user', { p_user_id: userId });
    if (error) {
      const status = String(error.code || '') === '42501' ? 403 : 400;
      return res.status(status).json({ error: error.message || 'Could not load this signature.' });
    }
    const employeeCode = String(data?.employeeCode || '').trim();
    const objectKey = String(data?.objectKey || '').trim();
    const prefix = `signature/${employeeCode}/`;
    if (!employeeCode || !objectKey.startsWith(prefix) || objectKey.includes('..')) {
      return res.status(404).json({ error: 'No digital signature found for your employee code.' });
    }
    if (req.body?.bytes) {
      const obj = await getR2S3Client().send(
        new GetObjectCommand({ Bucket: getR2BucketName(), Key: objectKey }),
      );
      const raw = obj?.Body ? await obj.Body.transformToByteArray() : null;
      if (!raw?.length) {
        return res.status(404).json({ error: 'No digital signature found for your employee code.' });
      }
      return res.json({
        contentType: String(data.contentType || obj.ContentType || 'image/png'),
        fileName: String(data.fileName || 'signature.png'),
        base64: Buffer.from(raw).toString('base64'),
      });
    }
    const url = await getSignedUrl(
      getR2S3Client(),
      new GetObjectCommand({
        Bucket: getR2BucketName(),
        Key: objectKey,
        ResponseContentType: data.contentType || 'image/png',
        ResponseContentDisposition: 'inline',
      }),
      { expiresIn: 600 },
    );
    return res.json({ url });
  } catch (err) {
    console.error('[employee-signature]', err?.message || err);
    return res.status(500).json({ error: 'Could not open the signature.' });
  }
});

app.post('/api/projects/oc/signoff-notify', einvoiceRateLimit, requireAuth, ocSignoffNotifyHandler('projects', '[projects/oc/signoff-notify]'));

/**
 * Projects PO At Glance: signature of the login that signed one approval stage.
 * pj_oc_signature_file checks Projects PO At Glance (or Finance Master) access; only Indus One
 * signature files (signature/{employee code}/…) are served. Body: { ocId, slot, bytes? }.
 */
app.post('/api/projects/oc/signature-file', requireAuth, async (req, res) => {
  try {
    const ocId = String(req.body?.ocId || '').trim();
    const slot = String(req.body?.slot || '').trim().toUpperCase();
    if (!ocId || !slot) return res.status(400).json({ error: 'Choose the PO and stage.' });
    const jwt = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const userDb = createClient(getSupabaseUrlForServer(), getSupabaseAnonKeyForServer(), {
      auth: { persistSession: false, autoRefreshToken: false },
      global: jwt ? { headers: { Authorization: `Bearer ${jwt}` } } : undefined,
    });
    const { data, error } = await userDb.rpc('pj_oc_signature_file', { p_oc_id: ocId, p_slot: slot });
    if (error) {
      const status = String(error.code || '') === '42501' ? 403 : 400;
      return res.status(status).json({ error: error.message || 'Could not load this signature.' });
    }
    const employeeCode = String(data?.employeeCode || '').trim();
    const objectKey = String(data?.objectKey || '').trim();
    if (!employeeCode || !objectKey.startsWith(`signature/${employeeCode}/`) || objectKey.includes('..')) {
      return res.status(404).json({ error: 'No digital signature found for this stage.' });
    }
    if (req.body?.bytes) {
      const obj = await getR2S3Client().send(new GetObjectCommand({ Bucket: getR2BucketName(), Key: objectKey }));
      const raw = obj?.Body ? await obj.Body.transformToByteArray() : null;
      if (!raw?.length) return res.status(404).json({ error: 'No digital signature found for this stage.' });
      return res.json({
        contentType: String(data.contentType || obj.ContentType || 'image/png'),
        base64: Buffer.from(raw).toString('base64'),
      });
    }
    const url = await getSignedUrl(
      getR2S3Client(),
      new GetObjectCommand({
        Bucket: getR2BucketName(),
        Key: objectKey,
        ResponseContentType: data.contentType || 'image/png',
        ResponseContentDisposition: 'inline',
      }),
      { expiresIn: 600 },
    );
    return res.json({ url });
  } catch (err) {
    console.error('[projects/oc/signature-file]', err?.message || err);
    return res.status(500).json({ error: 'Could not open the signature.' });
  }
});

app.post('/api/rm/oc/signoff-notify', einvoiceRateLimit, requireAuth, ocSignoffNotifyHandler('rm', '[rm/oc/signoff-notify]'));

app.post('/api/commercial/oc/signoff-notify', einvoiceRateLimit, requireAuth, ocSignoffNotifyHandler('commercial', '[commercial/oc/signoff-notify]'));
/** Commercial PO/WO approval: email the latest workflow action into the PO/WO's single thread. */
app.post('/api/commercial/po-wo/notify', einvoiceRateLimit, requireAuth, async (req, res) => {
  try {
    const result = await notifyPoWfMail({
      db: crmInHouseServiceClient(),
      poId: req.body?.poId,
      senderMailboxId: req.body?.senderMailboxId,
      caller: { userId: req.user?.id || null, emails: userEmailsFromRequest(req) },
    });
    return res.json(result);
  } catch (err) {
    const status = Number(err?.status) || 500;
    if (status >= 500) console.error('[commercial/po-wo/notify]', err?.message || err);
    const message = err?.message || 'Could not send the PO/WO approval email.';
    return res.status(status).json({ error: message, message });
  }
});
app.post('/api/marketing/oc/signoff-notify', einvoiceRateLimit, requireAuth, ocSignoffNotifyHandler('marketing', '[marketing/oc/signoff-notify]'));

/**
 * Commercial PO At Glance: signature of the login that signed one approval stage.
 * cm_oc_signature_file runs as the caller and checks Commercial PO At Glance access; only Indus One
 * signature files (signature/{employee code}/…) are served. Body: { ocId, slot, bytes? }.
 */
app.post('/api/commercial/oc/signature-file', requireAuth, async (req, res) => {
  try {
    const ocId = String(req.body?.ocId || '').trim();
    const slot = String(req.body?.slot || '').trim().toUpperCase();
    if (!ocId || !slot) return res.status(400).json({ error: 'Choose the PO and stage.' });
    const jwt = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const userDb = createClient(getSupabaseUrlForServer(), getSupabaseAnonKeyForServer(), {
      auth: { persistSession: false, autoRefreshToken: false },
      global: jwt ? { headers: { Authorization: `Bearer ${jwt}` } } : undefined,
    });
    const { data, error } = await userDb.rpc('cm_oc_signature_file', { p_oc_id: ocId, p_slot: slot });
    if (error) {
      const status = String(error.code || '') === '42501' ? 403 : 400;
      return res.status(status).json({ error: error.message || 'Could not load this signature.' });
    }
    const employeeCode = String(data?.employeeCode || '').trim();
    const objectKey = String(data?.objectKey || '').trim();
    if (!employeeCode || !objectKey.startsWith(`signature/${employeeCode}/`) || objectKey.includes('..')) {
      return res.status(404).json({ error: 'No digital signature found for this stage.' });
    }
    if (req.body?.bytes) {
      const obj = await getR2S3Client().send(new GetObjectCommand({ Bucket: getR2BucketName(), Key: objectKey }));
      const raw = obj?.Body ? await obj.Body.transformToByteArray() : null;
      if (!raw?.length) return res.status(404).json({ error: 'No digital signature found for this stage.' });
      return res.json({
        contentType: String(data.contentType || obj.ContentType || 'image/png'),
        base64: Buffer.from(raw).toString('base64'),
      });
    }
    const url = await getSignedUrl(
      getR2S3Client(),
      new GetObjectCommand({
        Bucket: getR2BucketName(),
        Key: objectKey,
        ResponseContentType: data.contentType || 'image/png',
        ResponseContentDisposition: 'inline',
      }),
      { expiresIn: 600 },
    );
    return res.json({ url });
  } catch (err) {
    console.error('[commercial/oc/signature-file]', err?.message || err);
    return res.status(500).json({ error: 'Could not open the signature.' });
  }
});

/**
 * Commercial → PO/WO Management: signature image for the approval Signatures section.
 * Body { poId, slot } → the signature captured when that stage was signed (cm_po_wf_signature_file);
 * Body { mine: true } → the caller's own saved signature, previewed before they sign (cm_po_wf_my_signature_file).
 * Both RPCs run as the caller and check Commercial / Finance access; only Indus One signature files of the
 * signer's own employee code (signature/{employee code}/…) are served. 404 { code: 'NO_SIGNATURE' } otherwise.
 */
const PO_WF_SIGNATURE_SLOTS = new Set(['CREATOR', 'COMMERCIAL_MANAGER', 'COMMERCIAL_HOD', 'FINANCE']);
app.post('/api/commercial/po-wo/signature-file', requireAuth, async (req, res) => {
  try {
    const mine = req.body?.mine === true;
    const poId = String(req.body?.poId || '').trim();
    const slot = String(req.body?.slot || '').trim().toUpperCase();
    if (!mine && (!poId || !PO_WF_SIGNATURE_SLOTS.has(slot))) {
      return res.status(400).json({ error: 'Choose the PO/WO and stage.' });
    }
    const jwt = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const userDb = createClient(getSupabaseUrlForServer(), getSupabaseAnonKeyForServer(), {
      auth: { persistSession: false, autoRefreshToken: false },
      global: jwt ? { headers: { Authorization: `Bearer ${jwt}` } } : undefined,
    });
    const { data, error } = mine
      ? await userDb.rpc('cm_po_wf_my_signature_file')
      : await userDb.rpc('cm_po_wf_signature_file', { p_po_id: poId, p_slot: slot });
    if (error) {
      const status = String(error.code || '') === '42501' ? 403 : 400;
      return res.status(status).json({ error: error.message || 'Could not load this signature.' });
    }
    const employeeCode = String(data?.employeeCode || '').trim();
    const objectKey = String(data?.objectKey || '').trim();
    if (!employeeCode || !objectKey.startsWith(`signature/${employeeCode}/`) || objectKey.includes('..')) {
      return res.status(404).json({ error: 'No digital signature on file.', code: 'NO_SIGNATURE' });
    }
    const url = await getSignedUrl(
      getR2S3Client(),
      new GetObjectCommand({
        Bucket: getR2BucketName(),
        Key: objectKey,
        ResponseContentType: data.contentType || 'image/png',
        ResponseContentDisposition: 'inline',
      }),
      { expiresIn: 600 },
    );
    return res.json({ url, employeeCode });
  } catch (err) {
    console.error('[commercial/po-wo/signature-file]', err?.message || err);
    return res.status(500).json({ error: 'Could not open the signature.' });
  }
});

/**
 * IEV / Maintenance / R&M / Marketing PO At Glance: signature of the login that signed one saved sign-off box.
 * oc_dept_signature_file checks that department's PO At Glance (or Finance Master) access; only Indus One
 * signature files (signature/{employee code}/…) are served. Body: { department, ocId, slot, bytes? }.
 */
const OC_SIGNATURE_DEPARTMENTS = new Set(['iev', 'maintenance', 'rm', 'marketing']);
app.post('/api/po-at-glance/signature-file', requireAuth, async (req, res) => {
  try {
    const department = String(req.body?.department || '').trim().toLowerCase();
    const ocId = String(req.body?.ocId || '').trim();
    const slot = String(req.body?.slot || '').trim().toUpperCase();
    if (!OC_SIGNATURE_DEPARTMENTS.has(department)) return res.status(400).json({ error: 'Unknown department.' });
    if (!ocId || !slot) return res.status(400).json({ error: 'Choose the PO and sign-off box.' });
    const jwt = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const userDb = createClient(getSupabaseUrlForServer(), getSupabaseAnonKeyForServer(), {
      auth: { persistSession: false, autoRefreshToken: false },
      global: jwt ? { headers: { Authorization: `Bearer ${jwt}` } } : undefined,
    });
    const { data, error } = await userDb.rpc('oc_dept_signature_file', { p_department: department, p_oc_id: ocId, p_slot: slot });
    if (error) {
      const status = String(error.code || '') === '42501' ? 403 : 400;
      return res.status(status).json({ error: error.message || 'Could not load this signature.' });
    }
    const employeeCode = String(data?.employeeCode || '').trim();
    const objectKey = String(data?.objectKey || '').trim();
    if (!employeeCode || !objectKey.startsWith(`signature/${employeeCode}/`) || objectKey.includes('..')) {
      return res.status(404).json({ error: 'No digital signature found for this sign-off.' });
    }
    if (req.body?.bytes) {
      const obj = await getR2S3Client().send(new GetObjectCommand({ Bucket: getR2BucketName(), Key: objectKey }));
      const raw = obj?.Body ? await obj.Body.transformToByteArray() : null;
      if (!raw?.length) return res.status(404).json({ error: 'No digital signature found for this sign-off.' });
      return res.json({
        contentType: String(data.contentType || obj.ContentType || 'image/png'),
        base64: Buffer.from(raw).toString('base64'),
      });
    }
    const url = await getSignedUrl(
      getR2S3Client(),
      new GetObjectCommand({
        Bucket: getR2BucketName(),
        Key: objectKey,
        ResponseContentType: data.contentType || 'image/png',
        ResponseContentDisposition: 'inline',
      }),
      { expiresIn: 600 },
    );
    return res.json({ url });
  } catch (err) {
    console.error('[po-at-glance/signature-file]', err?.message || err);
    return res.status(500).json({ error: 'Could not open the signature.' });
  }
});

/**
 * Probation Reviews: persisted signature of the person who signed one approval stage.
 * Authorization: indus_one.get_probation_review runs as the caller and only returns reviews they may
 * view. The signer's employee code is taken from that review row for the requested stage (never from
 * the request body), so a viewer can only open signatures of that review's actual signers. The image is
 * the Indus One signature (indus_one.employee_signatures → R2 signature/{employee code}/…).
 * Body: { reviewId, role: 'l1' | 'l2' | 'hr' | 'md' }. Returns { contentType, base64, employeeCode }.
 */
const PROBATION_SIGNATURE_STAGES = {
  l1: { signedAt: 'l1_submitted_at', codes: ['l1_signer_code', 'l1_code'] },
  l2: { signedAt: 'l2_signed_at', codes: ['l2_signer_code', 'l2_code'] },
  hr: { signedAt: 'hr_signed_at', codes: ['hr_signer_code', 'hr_code'] },
  md: { signedAt: 'md_signed_at', codes: ['md_signer_code', 'md_code'] },
};

/** Padded / unpadded variants of a numeric employee code (same rule as public.emp_codes_match). */
function probationCodeVariants(raw) {
  const code = String(raw || '').trim();
  if (!code) return [];
  const out = new Set([code]);
  if (/^\d+$/.test(code)) {
    const stripped = code.replace(/^0+/, '') || '0';
    out.add(stripped);
    for (let len = stripped.length + 1; len <= 8; len += 1) out.add(stripped.padStart(len, '0'));
  }
  return [...out];
}

app.post('/api/probation-reviews/signature-file', requireAuth, async (req, res) => {
  try {
    const reviewId = String(req.body?.reviewId || '').trim();
    const role = String(req.body?.role || '').trim().toLowerCase();
    const stage = PROBATION_SIGNATURE_STAGES[role];
    if (!reviewId || !stage) return res.status(400).json({ error: 'Choose the review and approval stage.' });

    const jwt = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const userDb = createClient(getSupabaseUrlForServer(), getSupabaseAnonKeyForServer(), {
      auth: { persistSession: false, autoRefreshToken: false },
      global: jwt ? { headers: { Authorization: `Bearer ${jwt}` } } : undefined,
    });
    const { data: review, error: reviewError } = await userDb
      .schema('indus_one')
      .rpc('get_probation_review', { p_id: reviewId });
    if (reviewError || !review?.id) {
      return res.status(403).json({ error: 'Not authorized to view this review.', code: 'NOT_AUTHORIZED' });
    }
    if (!review[stage.signedAt]) {
      return res.status(404).json({ error: 'This stage has not been signed yet.', code: 'NOT_SIGNED' });
    }

    const signerCodes = [];
    for (const field of stage.codes) {
      const code = String(review[field] || '').trim();
      if (code && !signerCodes.includes(code)) signerCodes.push(code);
    }
    if (role === 'hr' && !signerCodes.length) signerCodes.push('10935');

    const admin = crmInHouseServiceClient();
    let row = null;
    let signerCode = '';
    for (const code of signerCodes) {
      const { data: rows, error } = await admin
        .schema('indus_one')
        .from('employee_signatures')
        .select('employee_code, object_key, content_type, updated_at')
        .in('employee_code', probationCodeVariants(code))
        .order('updated_at', { ascending: false, nullsFirst: false })
        .limit(5);
      if (error) {
        console.error('[probation-reviews/signature-file] lookup', error.message || error);
        return res.status(500).json({
          error: 'Could not look up the signature. Grant SELECT on indus_one.employee_signatures to service_role.',
        });
      }
      row = (rows || []).find((r) => {
        const owner = String(r.employee_code || '').trim();
        const key = String(r.object_key || '').trim();
        return owner && key.startsWith(`signature/${owner}/`) && !key.includes('..');
      });
      if (row) {
        signerCode = code;
        break;
      }
    }
    if (!row) {
      return res.status(404).json({
        error: `No saved signature found for employee ${signerCodes.join(' / ') || '—'}.`,
        code: 'NO_SIGNATURE',
      });
    }

    const obj = await getR2S3Client().send(new GetObjectCommand({ Bucket: getR2BucketName(), Key: row.object_key }));
    const raw = obj?.Body ? await obj.Body.transformToByteArray() : null;
    if (!raw?.length) {
      return res.status(404).json({ error: `Signature file for employee ${signerCode} is empty.`, code: 'NO_SIGNATURE' });
    }
    return res.json({
      contentType: String(row.content_type || obj.ContentType || 'image/png'),
      employeeCode: String(row.employee_code || signerCode).trim(),
      base64: Buffer.from(raw).toString('base64'),
    });
  } catch (err) {
    console.error('[probation-reviews/signature-file]', err?.message || err);
    return res.status(500).json({ error: 'Could not open the signature.' });
  }
});

function sendExitEmailError(res, err, fallback) {
  const status = Number(err?.status) || 500;
  if (status >= 500) console.error('[employee-exit/email]', err?.message || err);
  const message = status >= 500 && !err?.status ? fallback : err?.message || fallback;
  return res.status(status).json({ error: message, message });
}

app.get('/api/admin/employee-exit/email/recipient', requireHrOrAdmin, async (req, res) => {
  try {
    const db = crmInHouseServiceClient();
    const [email, senders] = await Promise.all([
      resolveExitEmailRecipient(db, req.query?.employeeId),
      listExitEmailSenders(db, userEmailsFromRequest(req)),
    ]);
    return res.json({ email: email || null, senders });
  } catch (err) {
    return sendExitEmailError(res, err, 'Could not find the employee email.');
  }
});

/** Stage one PDF (under nginx 1mb). Final /email call sends all staged files in one message. */
app.post('/api/admin/employee-exit/email/attachment', einvoiceRateLimit, requireHrOrAdmin, async (req, res) => {
  try {
    const result = stageExitEmailAttachment({
      base64: req.body?.base64,
      fileName: req.body?.fileName,
      label: req.body?.label,
      userEmails: userEmailsFromRequest(req),
    });
    return res.json(result);
  } catch (err) {
    return sendExitEmailError(res, err, 'Could not upload the document.');
  }
});

app.post('/api/admin/employee-exit/email', einvoiceRateLimit, requireHrOrAdmin, async (req, res) => {
  try {
    const result = await sendExitDocumentsEmail({
      db: crmInHouseServiceClient(),
      employeeMasterId: req.body?.employeeId,
      to: req.body?.to,
      attachments: req.body?.attachments,
      attachmentIds: req.body?.attachmentIds,
      senderMail: req.body?.senderMail,
      userEmails: userEmailsFromRequest(req),
      senderEmail: req.profile?.email || req.user?.email || null,
    });
    return res.json(result);
  } catch (err) {
    return sendExitEmailError(res, err, 'Could not send the email.');
  }
});

app.post('/api/billing/dsc/sign-pdf', einvoiceRateLimit, requireBillingAccess, async (req, res) => {
  try {
    const pdfBase64 = String(req.body?.pdfBase64 || '').replace(/^data:application\/pdf;base64,/i, '');
    const thumbprint = String(req.body?.thumbprint || '')
      .replace(/[^0-9a-fA-F]/g, '')
      .toUpperCase();
    if (!pdfBase64 || !thumbprint) {
      return res.status(400).json({ message: 'PDF and USB DSC certificate are required to sign.' });
    }
    console.info('[dsc] sign-pdf start', { thumbprint, pinProvided: typeof req.body?.pin === 'string' && !!req.body.pin });
    const pdfBytes = Buffer.from(pdfBase64, 'base64');
    if (!pdfBytes.length) {
      return res.status(400).json({ message: 'The invoice PDF could not be read for signing.' });
    }
    let signPdfWithWindowsDsc;
    try {
      ({ signPdfWithWindowsDsc } = await import('./dscSignPdf.js'));
    } catch (importErr) {
      const err = new Error(
        'PDF signing is not available on this server. Install pdf-lib and @signpdf packages, then restart the API.'
      );
      err.status = 503;
      err.cause = importErr;
      throw err;
    }
    const signed = await signPdfWithWindowsDsc(pdfBytes, {
      thumbprint,
      pin: typeof req.body?.pin === 'string' ? req.body.pin : '',
      name: String(req.body?.name || ''),
      reason: String(req.body?.reason || 'I am the author of this document'),
      location: String(req.body?.location || ''),
    });
    res.json({
      pdfBase64: signed.toString('base64'),
      contentType: 'application/pdf',
    });
  } catch (err) {
    console.error('[dsc] sign-pdf failed', err);
    const status = Number(err?.status) || 500;
    const raw = String(err?.message || 'Could not cryptographically sign the PDF with the USB DSC.');
    let message = raw
      .replace(/D:\\[^\r\n]*/gi, '')
      .replace(/CategoryInfo[\s\S]*$/i, '')
      .replace(/FullyQualifiedErrorId[\s\S]*$/i, '')
      .replace(/\+\s*CategoryInfo[\s\S]*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    const keyMsg = message.match(
      /Windows could not open the USB DSC private key[^.]*\.(?:\s*[^.]+)?\./i
    );
    if (keyMsg) message = keyMsg[0].trim();
    if (/HyperPKI HYP2003 CSP India v3\.0|India v3\.0.*not available|Installed HyperPKI V1\.0 alone/i.test(raw)) {
      message =
        'This DSC needs HyperPKI HYP2003 CSP India v3.0 (eMudhra). Only HyperPKI V1.0 is installed on this PC, so Windows cannot open the token private key. Install/repair HyperPKI India v3.0, open HyperPKI Manager, enter the PIN, then try Download again.';
    } else if (/\[stale_thumbprint\]/i.test(raw)) {
      message =
        'Saved DSC certificate thumbprint is stale or does not match the Windows personal store. Open Edit DSC, Sign with the certificate on the plugged-in token, Save, then Download again.';
    } else if (/\[stale_or_token_only_thumbprint\]/i.test(raw)) {
      message =
        'That DSC thumbprint is not in the Windows personal store for this login. Enter the token PIN, Sign again (so the live USB certificate is used), Save, then Download.';
    } else if (/\[store_path_or_session\]/i.test(raw)) {
      message =
        'No DSC certificate is available for this Windows login (store empty or token key not linked). Plug in the token, open HyperPKI Manager and log in with the PIN. If Windows says “smart card requires drivers that are not present”, repair HyperPKI India v3.0 drivers, then Edit DSC → Refresh → Sign → Save → Download.';
    } else if (/\[cert_not_found\]|Certificate not found in the Windows personal store/i.test(raw)) {
      message =
        'DSC certificate was not found for signing. Plug the token in, unlock it in HyperPKI Manager. If Windows reports missing smart-card drivers for HYPERSECU, repair HyperPKI — then Edit DSC → Sign → Save → Download.';
    } else if (/drivers that are not present|smart card requires drivers/i.test(raw)) {
      message =
        'Windows reports Hypersecu smart-card drivers are not present. Repair/reinstall HyperPKI HYP2003 CSP India v3.0, open HyperPKI Manager, then try again.';
    } else if (/NTE_KEYSET_NOT_DEF|-2146893799|keyset is not defined/i.test(raw)) {
      message =
        'Windows could not open the USB DSC private key (keyset not defined). Plug the token in, start HyperPKI Certd/Manager, enter the PIN, and try Download again. If the certificate uses HyperPKI India v3.0, install that CSP — V1.0 alone is not enough.';
    }
    res.status(status).json({
      message: (message || 'Could not cryptographically sign the PDF with the USB DSC.').slice(0, 500),
    });
  }
});

app.post('/api/billing/e-invoice/generate', einvoiceRateLimit, requireBillingAccess, async (req, res) => {
  try {
    const { payload, billId, invoice } = req.body || {};
    if (!payload || typeof payload !== 'object') {
      return res.status(400).json({ message: 'Missing e-invoice payload body.' });
    }
    const invoicePin =
      Number(invoice?.buyerPin) || Number(invoice?.buyer?.pin) || Number(invoice?.buyer?.pinCode);
    // eslint-disable-next-line no-console
    console.log('Step1 - invoicePin from DB:', invoicePin);
    if (!payload.BuyerDtls || typeof payload.BuyerDtls !== 'object') {
      payload.BuyerDtls = {};
    }
    if (Number.isFinite(invoicePin) && invoicePin > 0) {
      payload.BuyerDtls.Pin = invoicePin;
    }
    const token = await authenticate();
    const finalPayload = await enrichPayloadForB2B(payload, token);
    // eslint-disable-next-line no-console
    console.log('Step2 - after enrichPayload Pin:', finalPayload.BuyerDtls?.Pin);
    const c = cfg();
    normalizeBuyerForB2B(finalPayload, finalPayload?.SellerDtls?.Gstin || c.gstin);
    // eslint-disable-next-line no-console
    console.log('Step3 - after normalizeBuyer Pin:', finalPayload.BuyerDtls?.Pin);

    // Force B2B recipient state consistency with GSTIN before generate call.
    const b = finalPayload?.BuyerDtls || {};
    const gst = String(b?.Gstin || '').trim().toUpperCase();
    if (gst && gst !== 'URP') {
      const gstState = normalizeStateCode(gst.slice(0, 2));
      if (gstState) {
        finalPayload.BuyerDtls = {
          ...b,
          Stcd: gstState,
          Pos: gstState,
          Pin: normalizePin(invoicePin) || normalizePin(b?.Pin),
        };
      }
    }

    if (!finalPayload.BuyerDtls?.Pin || finalPayload.BuyerDtls.Pin === 560001) {
      return res.status(422).json({
        message: 'Buyer PIN is missing or incorrect. Please update buyer details.',
      });
    }
    const finalBuyerState = normalizeStateCode(finalPayload?.BuyerDtls?.Stcd || String(gst || '').slice(0, 2));
    if (!pinMatchesState(finalPayload?.BuyerDtls?.Pin, finalBuyerState)) {
      const autoPinned = resolveStatePinnedBuyerPin(finalBuyerState, finalPayload?.BuyerDtls?.Pin);
      // eslint-disable-next-line no-console
      console.warn(
        `Buyer PIN ${finalPayload?.BuyerDtls?.Pin} mismatched state ${finalBuyerState}; auto-corrected to ${autoPinned}.`
      );
      finalPayload.BuyerDtls.Pin = autoPinned;
    }
    if (!pinMatchesState(finalPayload?.BuyerDtls?.Pin, finalBuyerState)) {
      return res.status(422).json({
        message: `Buyer PIN could not be resolved for buyer state ${finalBuyerState}. Please update buyer details.`,
      });
    }
    // eslint-disable-next-line no-console
    console.log('Step4 - FINAL Pin being sent:', finalPayload.BuyerDtls?.Pin);

    if (billId != null) {
      if (debugInvoiceSnapshots.size >= DEBUG_SNAPSHOT_MAX) {
        const firstKey = debugInvoiceSnapshots.keys().next().value;
        if (firstKey) debugInvoiceSnapshots.delete(firstKey);
      }
      debugInvoiceSnapshots.set(String(billId), {
        buyerGstin: invoice?.buyerGstin || invoice?.buyer?.gstin || finalPayload?.BuyerDtls?.Gstin || null,
        buyerPin:
          invoice?.buyerPin ||
          invoice?.buyer?.pin ||
          invoice?.buyer?.pinCode ||
          finalPayload?.BuyerDtls?.Pin ||
          null,
        buyerCity: invoice?.buyerCity || invoice?.buyer?.city || finalPayload?.BuyerDtls?.Loc || null,
        rawBuyer: invoice?.buyer || null,
        rawInvoice: invoice || null,
        payloadBuyer: finalPayload?.BuyerDtls || null,
      });
    }

    const url = `${c.baseUrl}/einvoice/type/GENERATE/version/V1_03?email=${encodeURIComponent(c.email)}`;
    const sellerGstin = String(finalPayload?.SellerDtls?.Gstin || c.gstin || '')
      .trim()
      .toUpperCase();
    const buyerGstin = String(finalPayload?.BuyerDtls?.Gstin || '')
      .trim()
      .toUpperCase();
    const buyerLooksGstin = /^[0-9A-Z]{15}$/.test(buyerGstin);

    // NIC IRN SupTyp must be B2B (or SEZ/export). B2C is rejected as "Invalid value in Type of Supply".
    if (!buyerLooksGstin) {
      return res.status(422).json({
        message:
          'Buyer GSTIN is missing or invalid. E-invoice requires a registered customer GSTIN (B2B).',
      });
    }
    if (sellerGstin && buyerGstin === sellerGstin) {
      return res.status(422).json({
        message:
          'Buyer GSTIN is the same as Indus (seller) GSTIN. ' +
          'Update the buyer on this invoice to the actual customer GSTIN, then generate e-invoice again.',
      });
    }

    // Force valid transaction details for Whitebooks/NIC IRN generate
    finalPayload.TranDtls = {
      TaxSch: 'GST',
      SupTyp: 'B2B',
      IgstOnIntra: 'N',
      RegRev: 'N',
    };
    // Never forward internal fields to the provider
    delete finalPayload._meta;

    const callGenerate = async (bodyPayload) =>
      fetch(url, {
        method: 'POST',
        headers: {
          ...authHeaders(token),
          'Content-Type': 'application/json',
          accept: '*/*',
        },
        body: JSON.stringify(bodyPayload),
      });

    let wbRes = await callGenerate(finalPayload);
    let wbData = await wbRes.json().catch(() => ({}));

    // If token expires unexpectedly, refresh once and retry.
    if (wbRes.status === 401) {
      const retryToken = await authenticate();
      const retryHeaders = {
        ...authHeaders(retryToken),
        'Content-Type': 'application/json',
        accept: '*/*',
      };
      wbRes = await fetch(url, { method: 'POST', headers: retryHeaders, body: JSON.stringify(finalPayload) });
      wbData = await wbRes.json().catch(() => ({}));
    }

    if (!wbRes.ok || !isProviderSuccess(wbData)) {
      const providerErrors = [
        ...extractProviderErrors(wbData),
        ...parseStatusDescErrors(wbData?.status_desc),
      ];
      const errorCodes = extractErrorCodes(wbData);
      const sameGstinHint = errorCodes.includes('2211')
        ? 'Buyer GSTIN equals Seller GSTIN. Please fix Buyer GSTIN in invoice data.'
        : null;
      const hasValidationError = providerErrors.length > 0 || errorCodes.length > 0;
      const statusForClient = wbRes.ok
        ? (hasValidationError ? 422 : 502)
        : (wbRes.status >= 400 ? wbRes.status : 502);
      return res.status(statusForClient).json({
        message:
          sameGstinHint ||
          providerErrors[0] ||
          wbData?.status_desc ||
          wbData?.message ||
          `Whitebooks generate failed (${wbRes.status})`,
        errors: providerErrors,
        providerResponse: wbData,
      });
    }
    const mapped = mapGenerateResponse(wbData);
    if (!mapped.irn) {
      return res.status(422).json({
        message: wbData?.status_desc || 'Whitebooks did not return IRN.',
        providerResponse: wbData,
      });
    }
    let rawSignedQr = mapped.rawSignedQr;
    if (!rawSignedQr) {
      rawSignedQr = await fetchSignedQrPayload(token, mapped.irn);
    }
    const signedQR = (await signedQrToImageDataUrl(rawSignedQr)) || rawSignedQr || null;
    if (!signedQR) {
      console.warn(
        '[e-invoice] IRN returned without a signed QR.',
        'response keys:',
        Object.keys(wbData || {}).join(','),
        'data keys:',
        wbData?.data && typeof wbData.data === 'object' ? Object.keys(wbData.data).join(',') : typeof wbData?.data
      );
    }
    res.json({
      billId: billId ?? null,
      irn: mapped.irn,
      ackNo: mapped.ackNo,
      ackDt: mapped.ackDt,
      signedQR,
      signedQrPayload: rawSignedQr || null,
      signedInvoice: mapped.signedInvoice,
      providerResponse: wbData,
    });
  } catch (err) {
    const status = Number(err?.status) || 500;
    const message = err?.message || 'Failed to generate IRN.';
    const providerResponse = err?.details?.providerResponse;
    const errors = Array.isArray(err?.details?.errors) ? err.details.errors : undefined;
    res.status(status).json({
      message,
      ...(errors ? { errors } : {}),
      ...(providerResponse ? { providerResponse } : {}),
    });
  }
});

async function fetchSignedQrPayload(token, irn) {
  const id = String(irn || '').trim();
  if (!id) return null;
  const c = cfg();
  const url = `${c.baseUrl}/einvoice/type/GETIRN/version/V1_03?param1=${encodeURIComponent(id)}&email=${encodeURIComponent(c.email)}`;
  const wbRes = await fetch(url, {
    method: 'GET',
    headers: {
      ...authHeaders(token),
      accept: '*/*',
    },
  });
  const wbData = await wbRes.json().catch(() => ({}));
  if (!wbRes.ok) {
    console.warn('[e-invoice] GETIRN failed', wbRes.status, wbData?.status_desc || wbData?.message || '');
    return null;
  }
  return findSignedQrCode(wbData);
}

app.post('/api/billing/e-invoice/qr', einvoiceRateLimit, requireBillingAccess, async (req, res) => {
  try {
    const irn = String(req.body?.irn || '').trim();
    if (!irn) return res.status(400).json({ message: 'irn is required.' });
    const token = await authenticate();
    const rawSignedQr = await fetchSignedQrPayload(token, irn);
    const signedQR = (await signedQrToImageDataUrl(rawSignedQr)) || rawSignedQr || null;
    if (!signedQR) {
      return res.status(404).json({
        message: 'No signed QR was returned for this IRN. NIC only keeps it for a short time after generation.',
      });
    }
    res.json({ irn, signedQR, signedQrPayload: rawSignedQr || null });
  } catch (err) {
    const status = Number(err?.status) || 500;
    res.status(status).json({ message: err?.message || 'Failed to load the e-invoice QR.' });
  }
});

app.post('/api/billing/e-invoice/cancel', einvoiceRateLimit, requireBillingAccess, async (req, res) => {
  try {
    const { irn, reason = 'Wrong entry', cancelReasonCode = '1' } = req.body || {};
    if (!irn) return res.status(400).json({ message: 'irn is required.' });
    const token = await authenticate();
    const c = cfg();
    const url = `${c.baseUrl}/einvoice/type/CANCEL/version/V1_03?email=${encodeURIComponent(c.email)}`;
    const wbRes = await fetch(url, {
      method: 'POST',
      headers: {
        ...authHeaders(token),
        'Content-Type': 'application/json',
        accept: '*/*',
      },
      body: JSON.stringify({
        Irn: irn,
        CnlRsn: String(cancelReasonCode),
        CnlRem: String(reason),
      }),
    });
    const wbData = await wbRes.json().catch(() => ({}));
    if (!wbRes.ok) {
      return res.status(wbRes.status).json({
        message: wbData?.status_desc || wbData?.message || `Whitebooks cancel failed (${wbRes.status})`,
        providerResponse: wbData,
      });
    }
    res.json(wbData);
  } catch (err) {
    const status = Number(err?.status) || 500;
    const message = err?.message || 'Failed to cancel IRN.';
    const providerResponse = err?.details?.providerResponse;
    res.status(status).json({
      message,
      ...(providerResponse ? { providerResponse } : {}),
    });
  }
});

// Uploads: browser -> Express -> R2 (avoids R2 bucket CORS on PUT). Opens still use presign-get.
app.post(
  '/api/software-subscriptions/r2/upload',
  (req, res, next) => {
    r2InvoiceUpload.single('file')(req, res, (err) => {
      if (!err) {
        next();
        return;
      }
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(400).json({ message: `File too large (max ${R2_MAX_ATTACHMENT_BYTES} bytes).` });
        return;
      }
      res.status(400).json({ message: err.message || 'Upload failed.' });
    });
  },
  requireSoftwareSubscriptionsR2,
  async (req, res) => {
    try {
      const bucket = getR2BucketName();

      const sid = String(req.body?.subscriptionId || '').trim();
      if (!isUuidLike(sid)) {
        return res.status(400).json({ message: 'subscriptionId must be a UUID.' });
      }

      const rawName = String(req.body?.fileName || '').trim();
      if (!rawName) {
        return res.status(400).json({ message: 'fileName is required.' });
      }

      if (!req.file?.buffer) {
        return res.status(400).json({ message: 'file is required (multipart field name: file).' });
      }

      const contentTypeHint = String(req.body?.contentType || req.file.mimetype || '').trim();
      const resolvedType = resolveR2ContentType(rawName, contentTypeHint || null);
      const safeName = sanitizeR2UploadFileName(rawName);
      const objectKey = `${R2_SOFTWARE_SUB_KEY_PREFIX}${sid}/${Date.now()}-${safeName}`;

      const client = getR2S3Client();
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: objectKey,
          Body: req.file.buffer,
          ContentType: resolvedType,
        })
      );

      res.json({ objectKey, bucket, contentType: resolvedType });
    } catch (err) {
      const status = Number(err?.status) || 500;
      res.status(status).json({ message: err?.message || 'Upload failed.' });
    }
  }
);

app.post('/api/software-subscriptions/r2/presign-get', requireSoftwareSubscriptionsR2, async (req, res) => {
  try {
    const bucket = getR2BucketName();

    const objectKey = normalizeSoftwareSubObjectKey(req.body?.objectKey);
    if (!objectKey.startsWith(R2_SOFTWARE_SUB_KEY_PREFIX) || objectKey.includes('..') || objectKey.includes('//')) {
      return res.status(400).json({ message: 'Invalid object key.' });
    }

    let getUrl;
    try {
      const client = getR2S3Client();
      const getCmd = new GetObjectCommand({ Bucket: bucket, Key: objectKey });
      getUrl = await getSignedUrl(client, getCmd, { expiresIn: R2_PRESIGN_GET_EXPIRES_SEC });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[server] software-subscriptions presign-get R2 error:', err?.name, err?.message || err);
      const status = Number(err?.status) || 500;
      return res.status(status).json({
        message: err?.message || 'Could not create download link. Check R2 configuration on the server.',
      });
    }
    res.json({ getUrl });
  } catch (err) {
    const status = Number(err?.status) || 500;
    if (status >= 500) {
      // eslint-disable-next-line no-console
      console.error('[server] software-subscriptions presign-get failed:', err?.message || err);
    }
    res.status(status).json({ message: err?.message || 'Presign GET failed.' });
  }
});

app.post('/api/software-subscriptions/r2/delete', requireSoftwareSubscriptionsR2, async (req, res) => {
  try {
    const bucket = getR2BucketName();

    const objectKey = normalizeSoftwareSubObjectKey(req.body?.objectKey);
    if (!objectKey.startsWith(R2_SOFTWARE_SUB_KEY_PREFIX) || objectKey.includes('..') || objectKey.includes('//')) {
      return res.status(400).json({ message: 'Invalid object key.' });
    }

    const client = getR2S3Client();
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: objectKey }));
    res.json({ ok: true, objectKey });
  } catch (err) {
    const status = Number(err?.status) || 500;
    if (status >= 500) {
      // eslint-disable-next-line no-console
      console.error('[server] software-subscriptions delete failed:', err?.message || err);
    }
    res.status(status).json({ message: err?.message || 'Delete failed.' });
  }
});

// IT Support ticket attachments (max 10 MB each; keys under it-support/)
app.post(
  '/api/it-support/r2/upload',
  (req, res, next) => {
    r2ItSupportUpload.single('file')(req, res, (err) => {
      if (!err) {
        next();
        return;
      }
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(400).json({ message: `File too large (max ${R2_IT_SUPPORT_MAX_BYTES} bytes).` });
        return;
      }
      res.status(400).json({ message: err.message || 'Upload failed.' });
    });
  },
  requireItSupportR2,
  async (req, res) => {
    try {
      const bucket = getR2BucketName();
      const ticketId = String(req.body?.ticketId || '').trim();
      if (!isUuidLike(ticketId)) {
        return res.status(400).json({ message: 'ticketId must be a UUID.' });
      }

      const rawName = String(req.body?.fileName || '').trim();
      if (!rawName) {
        return res.status(400).json({ message: 'fileName is required.' });
      }
      if (!req.file?.buffer) {
        return res.status(400).json({ message: 'file is required (multipart field name: file).' });
      }

      const contentTypeHint = String(req.body?.contentType || req.file.mimetype || '').trim();
      const resolvedType = resolveR2ContentType(rawName, contentTypeHint || null);
      const safeName = sanitizeR2UploadFileName(rawName);
      const objectKey = `${R2_IT_SUPPORT_KEY_PREFIX}${ticketId}/${Date.now()}-${safeName}`;

      const client = getR2S3Client();
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: objectKey,
          Body: req.file.buffer,
          ContentType: resolvedType,
        })
      );

      res.json({
        objectKey,
        bucket,
        contentType: resolvedType,
        sizeBytes: req.file.buffer.length,
      });
    } catch (err) {
      const status = Number(err?.status) || 500;
      res.status(status).json({ message: err?.message || 'Upload failed.' });
    }
  }
);

app.post('/api/it-support/r2/presign-get', requireItSupportR2, async (req, res) => {
  try {
    const bucket = getR2BucketName();
    const objectKey = normalizeItSupportObjectKey(req.body?.objectKey);
    if (!objectKey.startsWith(R2_IT_SUPPORT_KEY_PREFIX) || objectKey.includes('..') || objectKey.includes('//')) {
      return res.status(400).json({ message: 'Invalid object key.' });
    }

    const client = getR2S3Client();
    const getCmd = new GetObjectCommand({ Bucket: bucket, Key: objectKey });
    const getUrl = await getSignedUrl(client, getCmd, { expiresIn: R2_PRESIGN_GET_EXPIRES_SEC });
    res.json({ getUrl });
  } catch (err) {
    const status = Number(err?.status) || 500;
    if (status >= 500) {
      // eslint-disable-next-line no-console
      console.error('[server] it-support presign-get failed:', err?.message || err);
    }
    res.status(status).json({ message: err?.message || 'Presign GET failed.' });
  }
});

app.post('/api/it-support/r2/delete', requireItSupportR2, async (req, res) => {
  try {
    const bucket = getR2BucketName();
    const objectKey = normalizeItSupportObjectKey(req.body?.objectKey);
    if (!objectKey.startsWith(R2_IT_SUPPORT_KEY_PREFIX) || objectKey.includes('..') || objectKey.includes('//')) {
      return res.status(400).json({ message: 'Invalid object key.' });
    }

    const client = getR2S3Client();
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: objectKey }));
    res.json({ ok: true, objectKey });
  } catch (err) {
    const status = Number(err?.status) || 500;
    if (status >= 500) {
      // eslint-disable-next-line no-console
      console.error('[server] it-support delete failed:', err?.message || err);
    }
    res.status(status).json({ message: err?.message || 'Delete failed.' });
  }
});

// Fleet management: Cloudflare R2 (same bucket; keys under fleet/documents/… and fleet/drivers/…).
app.post(
  '/api/fleet/r2/upload',
  (req, res, next) => {
    r2InvoiceUpload.single('file')(req, res, (err) => {
      if (!err) {
        next();
        return;
      }
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(400).json({ message: `File too large (max ${R2_MAX_ATTACHMENT_BYTES} bytes).` });
        return;
      }
      res.status(400).json({ message: err.message || 'Upload failed.' });
    });
  },
  requireFleetR2,
  async (req, res) => {
    try {
      const user = req.user;
      if (!user?.id) {
        return res.status(401).json({ message: 'Invalid or expired session.' });
      }
      const bucket = getR2BucketName();

      const scope = String(req.body?.scope || '').trim();
      const basePrefix = getFleetKeyPrefixForScope(scope);
      if (!basePrefix) {
        return res.status(400).json({ message: 'scope must be documents or drivers.' });
      }

      const segment = normalizeFleetUploadSegment(req.body?.segment);
      if (!segment) {
        return res.status(400).json({ message: 'segment is required (min 4 safe characters after sanitization).' });
      }

      const rawName = String(req.body?.fileName || '').trim();
      if (!rawName) {
        return res.status(400).json({ message: 'fileName is required.' });
      }

      if (!req.file?.buffer) {
        return res.status(400).json({ message: 'file is required (multipart field name: file).' });
      }

      const contentTypeHint = String(req.body?.contentType || req.file.mimetype || '').trim();
      const resolvedType = resolveR2ContentType(rawName, contentTypeHint || null);
      const safeName = sanitizeR2UploadFileName(rawName);
      const objectKey = `${basePrefix}${user.id}/${segment}/${Date.now()}-${safeName}`;

      const client = getR2S3Client();
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: objectKey,
          Body: req.file.buffer,
          ContentType: resolvedType,
        })
      );

      res.json({ objectKey, bucket, contentType: resolvedType });
    } catch (err) {
      const status = Number(err?.status) || 500;
      res.status(status).json({ message: err?.message || 'Upload failed.' });
    }
  }
);

app.post('/api/fleet/r2/presign-get', requireFleetR2, async (req, res) => {
  try {
    const bucket = getR2BucketName();

    const objectKey = String(req.body?.objectKey || '').trim();
    assertFleetObjectKeyAllowed(objectKey);

    const client = getR2S3Client();
    const getCmd = new GetObjectCommand({ Bucket: bucket, Key: objectKey });
    const getUrl = await getSignedUrl(client, getCmd, { expiresIn: R2_PRESIGN_GET_EXPIRES_SEC });
    res.json({ getUrl });
  } catch (err) {
    const status = Number(err?.status) || 500;
    res.status(status).json({ message: err?.message || 'Presign GET failed.' });
  }
});

// HR Calling Master: Cloudflare R2 (same bucket indus-erp-uploads; keys under hr-calling/).
app.post(
  '/api/hr-calling/r2/upload',
  (req, res, next) => {
    r2InvoiceUpload.single('file')(req, res, (err) => {
      if (!err) {
        next();
        return;
      }
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(400).json({ message: `File too large (max ${R2_MAX_ATTACHMENT_BYTES} bytes).` });
        return;
      }
      res.status(400).json({ message: err.message || 'Upload failed.' });
    });
  },
  requireHrCallingR2,
  async (req, res) => {
    try {
      const user = req.user;
      if (!user?.id) {
        return res.status(401).json({ message: 'Invalid or expired session.' });
      }
      const bucket = getR2BucketName();

      const candidateKey = sanitizeR2UploadFileName(String(req.body?.candidateKey || 'draft').trim() || 'draft');
      const rawName = String(req.body?.fileName || '').trim();
      if (!rawName) {
        return res.status(400).json({ message: 'fileName is required.' });
      }
      if (!req.file?.buffer) {
        return res.status(400).json({ message: 'file is required (multipart field name: file).' });
      }

      const contentTypeHint = String(req.body?.contentType || req.file.mimetype || '').trim();
      const resolvedType = resolveR2ContentType(rawName, contentTypeHint || null);
      const safeName = sanitizeR2UploadFileName(rawName);
      const objectKey = `${R2_HR_CALLING_KEY_PREFIX}${user.id}/${candidateKey}/${Date.now()}-${safeName}`;

      const client = getR2S3Client();
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: objectKey,
          Body: req.file.buffer,
          ContentType: resolvedType,
        })
      );

      res.json({ objectKey, bucket, contentType: resolvedType, fileName: safeName });
    } catch (err) {
      const status = Number(err?.status) || 500;
      res.status(status).json({ message: err?.message || 'Upload failed.' });
    }
  }
);

app.post('/api/hr-calling/r2/presign-get', requireHrCallingR2, async (req, res) => {
  try {
    const bucket = getR2BucketName();
    const objectKey = String(req.body?.objectKey || '').trim();
    if (!objectKey.startsWith(R2_HR_CALLING_KEY_PREFIX) || objectKey.includes('..') || objectKey.includes('//')) {
      return res.status(400).json({ message: 'Invalid object key.' });
    }

    const client = getR2S3Client();
    const getCmd = new GetObjectCommand({ Bucket: bucket, Key: objectKey });
    const getUrl = await getSignedUrl(client, getCmd, { expiresIn: R2_PRESIGN_GET_EXPIRES_SEC });
    res.json({ getUrl });
  } catch (err) {
    const status = Number(err?.status) || 500;
    res.status(status).json({ message: err?.message || 'Presign GET failed.' });
  }
});

// Commercial Manpower PO documents: Cloudflare R2 (keys under commercial-po/{poId}/{folder}/…).
app.post(
  '/api/commercial-po/r2/upload',
  (req, res, next) => {
    r2CommercialPoUpload.single('file')(req, res, (err) => {
      if (!err) {
        next();
        return;
      }
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(400).json({ message: `File too large (max ${R2_COMMERCIAL_PO_MAX_BYTES} bytes).` });
        return;
      }
      res.status(400).json({ message: err.message || 'Upload failed.' });
    });
  },
  requireCommercialPoR2,
  async (req, res) => {
    try {
      const bucket = getR2BucketName();
      const poId = sanitizeR2UploadFileName(String(req.body?.poId || 'draft').trim() || 'draft');
      const folder = String(req.body?.folder || '').trim();
      if (!R2_COMMERCIAL_PO_FOLDERS.has(folder)) {
        return res.status(400).json({
          message: `folder must be one of: ${[...R2_COMMERCIAL_PO_FOLDERS].join(', ')}`,
        });
      }

      const rawName = String(req.body?.fileName || '').trim();
      if (!rawName) {
        return res.status(400).json({ message: 'fileName is required.' });
      }
      if (!req.file?.buffer) {
        return res.status(400).json({ message: 'file is required (multipart field name: file).' });
      }

      const contentTypeHint = String(req.body?.contentType || req.file.mimetype || '').trim();
      const resolvedType = resolveR2ContentType(rawName, contentTypeHint || null);
      const safeName = sanitizeR2UploadFileName(rawName);
      const objectKey = `${R2_COMMERCIAL_PO_KEY_PREFIX}${poId}/${folder}/${Date.now()}-${safeName}`;

      const client = getR2S3Client();
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: objectKey,
          Body: req.file.buffer,
          ContentType: resolvedType,
        })
      );

      res.json({ objectKey, bucket, contentType: resolvedType, fileName: safeName });
    } catch (err) {
      const status = Number(err?.status) || 500;
      res.status(status).json({ message: err?.message || 'Upload failed.' });
    }
  }
);

app.post('/api/commercial-po/r2/presign-get', requireCommercialPoR2, async (req, res) => {
  try {
    const bucket = getR2BucketName();
    const objectKey = String(req.body?.objectKey || '').trim();
    assertCommercialPoObjectKeyAllowed(objectKey);

    const downloadName = sanitizeR2UploadFileName(
      String(req.body?.fileName || objectKey.split('/').pop() || 'download').trim() || 'download'
    );
    const asDownload = Boolean(req.body?.download);

    const client = getR2S3Client();
    const getCmd = new GetObjectCommand({
      Bucket: bucket,
      Key: objectKey,
      ...(asDownload
        ? { ResponseContentDisposition: `attachment; filename="${downloadName}"` }
        : {}),
    });
    const getUrl = await getSignedUrl(client, getCmd, { expiresIn: R2_PRESIGN_GET_EXPIRES_SEC });
    res.json({ getUrl });
  } catch (err) {
    const status = Number(err?.status) || 500;
    res.status(status).json({ message: err?.message || 'Presign GET failed.' });
  }
});

app.post(
  '/api/marketing/expo-r2/upload',
  (req, res, next) => {
    r2InvoiceUpload.single('file')(req, res, (err) => {
      if (!err) {
        next();
        return;
      }
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(400).json({ message: `File too large (max ${R2_MAX_ATTACHMENT_BYTES} bytes).` });
        return;
      }
      res.status(400).json({ message: err.message || 'Upload failed.' });
    });
  },
  requireMarketingExpoR2,
  async (req, res) => {
    try {
      const user = req.user;
      if (!user?.id) {
        return res.status(401).json({ message: 'Invalid or expired session.' });
      }
      const bucket = getR2BucketName();
      const rawName = String(req.body?.fileName || '').trim();
      if (!rawName) {
        return res.status(400).json({ message: 'fileName is required.' });
      }
      if (fileExtFromName(rawName) !== 'pdf') {
        return res.status(400).json({ message: 'Only PDF files can be uploaded.' });
      }
      if (!req.file?.buffer) {
        return res.status(400).json({ message: 'file is required (multipart field name: file).' });
      }

      const safeName = sanitizeR2UploadFileName(rawName);
      const objectKey = `${R2_MARKETING_EXPO_KEY_PREFIX}${user.id}/${Date.now()}-${safeName}`;
      const client = getR2S3Client();
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: objectKey,
          Body: req.file.buffer,
          ContentType: 'application/pdf',
        })
      );

      res.json({ objectKey, bucket, contentType: 'application/pdf', fileName: safeName });
    } catch (err) {
      const status = Number(err?.status) || 500;
      res.status(status).json({ message: err?.message || 'Upload failed.' });
    }
  }
);

// IEV New Tender documents: Cloudflare R2 (keys under fire-tender/tenders/{tenderId}/…).
app.post(
  '/api/fire-tender/r2/upload',
  (req, res, next) => {
    r2FireTenderUpload.single('file')(req, res, (err) => {
      if (!err) {
        next();
        return;
      }
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(400).json({ message: `File too large (max ${R2_FIRE_TENDER_MAX_BYTES} bytes).` });
        return;
      }
      res.status(400).json({ message: err.message || 'Upload failed.' });
    });
  },
  requireFireTenderR2,
  async (req, res) => {
    try {
      const bucket = getR2BucketName();
      const tenderId = sanitizeR2UploadFileName(String(req.body?.tenderId || '').trim());
      if (!tenderId) {
        return res.status(400).json({ message: 'tenderId is required.' });
      }

      const rawName = String(req.body?.fileName || '').trim();
      if (!rawName) {
        return res.status(400).json({ message: 'fileName is required.' });
      }
      if (!req.file?.buffer) {
        return res.status(400).json({ message: 'file is required (multipart field name: file).' });
      }

      const contentTypeHint = String(req.body?.contentType || req.file.mimetype || '').trim();
      const resolvedType = resolveR2ContentType(rawName, contentTypeHint || null);
      const safeName = sanitizeR2UploadFileName(rawName);
      const objectKey = `${R2_FIRE_TENDER_KEY_PREFIX}${tenderId}/${Date.now()}-${safeName}`;

      const client = getR2S3Client();
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: objectKey,
          Body: req.file.buffer,
          ContentType: resolvedType,
        })
      );

      res.json({ objectKey, bucket, contentType: resolvedType, fileName: safeName });
    } catch (err) {
      const status = Number(err?.status) || 500;
      res.status(status).json({ message: err?.message || 'Upload failed.' });
    }
  }
);

app.post('/api/marketing/expo-r2/presign-get', requireMarketingExpoR2, async (req, res) => {
  try {
    const bucket = getR2BucketName();
    const objectKey = String(req.body?.objectKey || '').trim();
    if (!objectKey.startsWith(R2_MARKETING_EXPO_KEY_PREFIX) || objectKey.includes('..') || objectKey.includes('//')) {
      return res.status(400).json({ message: 'Invalid object key.' });
    }
    const client = getR2S3Client();
    const getCmd = new GetObjectCommand({ Bucket: bucket, Key: objectKey });
    const getUrl = await getSignedUrl(client, getCmd, { expiresIn: R2_PRESIGN_GET_EXPIRES_SEC });
    res.json({ getUrl });
  } catch (err) {
    const status = Number(err?.status) || 500;
    res.status(status).json({ message: err?.message || 'Presign GET failed.' });
  }
});

app.post('/api/fire-tender/r2/presign-get', requireFireTenderR2, async (req, res) => {
  try {
    const bucket = getR2BucketName();
    const objectKey = String(req.body?.objectKey || '').trim();
    assertFireTenderObjectKeyAllowed(objectKey);

    const downloadName = sanitizeR2UploadFileName(
      String(req.body?.fileName || objectKey.split('/').pop() || 'download').trim() || 'download'
    );
    const asDownload = Boolean(req.body?.download);

    const client = getR2S3Client();
    const getCmd = new GetObjectCommand({
      Bucket: bucket,
      Key: objectKey,
      ...(asDownload
        ? { ResponseContentDisposition: `attachment; filename="${downloadName}"` }
        : {}),
    });
    const getUrl = await getSignedUrl(client, getCmd, { expiresIn: R2_PRESIGN_GET_EXPIRES_SEC });
    res.json({ getUrl });
  } catch (err) {
    const status = Number(err?.status) || 500;
    res.status(status).json({ message: err?.message || 'Presign GET failed.' });
  }
});

app.post('/api/commercial-po/r2/share-link', requireCommercialPoR2, async (req, res) => {
  try {
    const objectKey = String(req.body?.objectKey || '').trim();
    assertCommercialPoObjectKeyAllowed(objectKey);
    pruneCommercialPoShareLinks();

    const code = crypto.randomBytes(16).toString('hex');
    commercialPoShareLinks.set(code, {
      objectKey,
      expiresAt: Date.now() + COMMERCIAL_PO_SHARE_TTL_MS,
    });

    const shareUrl = `/api/commercial-po/f/${code}`;
    res.json({ code, shareUrl });
  } catch (err) {
    const status = Number(err?.status) || 500;
    res.status(status).json({ message: err?.message || 'Share link failed.' });
  }
});

app.post(
  '/api/admin-policies/r2/upload',
  (req, res, next) => {
    r2InvoiceUpload.single('file')(req, res, (err) => {
      if (!err) {
        next();
        return;
      }
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(400).json({ message: `File too large (max ${R2_MAX_ATTACHMENT_BYTES} bytes).` });
        return;
      }
      res.status(400).json({ message: err.message || 'Upload failed.' });
    });
  },
  requireAdminPoliciesR2,
  async (req, res) => {
    try {
      const user = req.user;
      if (!user?.id) {
        return res.status(401).json({ message: 'Invalid or expired session.' });
      }
      const bucket = getR2BucketName();
      const documentId = String(req.body?.documentId || '').trim();
      if (!isUuidLike(documentId)) {
        return res.status(400).json({ message: 'documentId must be a UUID.' });
      }

      const rawName = String(req.body?.fileName || '').trim();
      if (!rawName) {
        return res.status(400).json({ message: 'fileName is required.' });
      }
      if (!req.file?.buffer) {
        return res.status(400).json({ message: 'file is required (multipart field name: file).' });
      }

      const contentTypeHint = String(req.body?.contentType || req.file.mimetype || '').trim();
      const resolvedType = resolveR2ContentType(rawName, contentTypeHint || null);
      const safeName = sanitizeR2UploadFileName(rawName);
      const objectKey = `${R2_ADMIN_POLICIES_KEY_PREFIX}${user.id}/${documentId}/${Date.now()}-${safeName}`;

      const client = getR2S3Client();
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: objectKey,
          Body: req.file.buffer,
          ContentType: resolvedType,
        })
      );

      res.json({ objectKey, bucket, contentType: resolvedType, fileName: safeName });
    } catch (err) {
      const status = Number(err?.status) || 500;
      res.status(status).json({ message: err?.message || 'Upload failed.' });
    }
  }
);

app.post('/api/admin-policies/r2/presign-get', requireAdminPoliciesR2, async (req, res) => {
  try {
    const bucket = getR2BucketName();
    const objectKey = String(req.body?.objectKey || '').trim().replace(/^\/+/, '');
    if (
      !objectKey.startsWith(R2_ADMIN_POLICIES_KEY_PREFIX) ||
      objectKey.includes('..') ||
      objectKey.includes('//')
    ) {
      return res.status(400).json({ message: 'Invalid object key.' });
    }

    const downloadName = sanitizeR2UploadFileName(
      String(req.body?.fileName || objectKey.split('/').pop() || 'download').trim() || 'download'
    );
    const asDownload = Boolean(req.body?.download);

    const client = getR2S3Client();
    const getCmd = new GetObjectCommand({
      Bucket: bucket,
      Key: objectKey,
      ...(asDownload ? { ResponseContentDisposition: `attachment; filename="${downloadName}"` } : {}),
    });
    const getUrl = await getSignedUrl(client, getCmd, { expiresIn: R2_PRESIGN_GET_EXPIRES_SEC });
    res.json({ getUrl });
  } catch (err) {
    const status = Number(err?.status) || 500;
    res.status(status).json({ message: err?.message || 'Presign GET failed.' });
  }
});

app.post('/api/admin-policies/r2/delete', requireAdminPoliciesR2, async (req, res) => {
  try {
    const bucket = getR2BucketName();
    const objectKey = String(req.body?.objectKey || '').trim().replace(/^\/+/, '');
    if (
      !objectKey.startsWith(R2_ADMIN_POLICIES_KEY_PREFIX) ||
      objectKey.includes('..') ||
      objectKey.includes('//')
    ) {
      return res.status(400).json({ message: 'Invalid object key.' });
    }

    const client = getR2S3Client();
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: objectKey }));
    res.json({ ok: true, objectKey });
  } catch (err) {
    const status = Number(err?.status) || 500;
    res.status(status).json({ message: err?.message || 'Delete failed.' });
  }
});

// Employee joining documents (Admin Onboarding): R2 keys under admin-joining/.
app.post(
  '/api/admin-joining/r2/upload',
  (req, res, next) => {
    r2InvoiceUpload.single('file')(req, res, (err) => {
      if (!err) {
        next();
        return;
      }
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(400).json({ message: `File too large (max ${R2_MAX_ATTACHMENT_BYTES} bytes).` });
        return;
      }
      res.status(400).json({ message: err.message || 'Upload failed.' });
    });
  },
  requireAdminPoliciesR2,
  async (req, res) => {
    try {
      const user = req.user;
      if (!user?.id) {
        return res.status(401).json({ message: 'Invalid or expired session.' });
      }
      const bucket = getR2BucketName();
      const employeeMasterId = String(req.body?.employeeMasterId || '').trim();
      if (!/^\d+$/.test(employeeMasterId)) {
        return res.status(400).json({ message: 'employeeMasterId must be a number.' });
      }
      const documentId = String(req.body?.documentId || '').trim();
      if (!isUuidLike(documentId)) {
        return res.status(400).json({ message: 'documentId must be a UUID.' });
      }

      const rawName = String(req.body?.fileName || '').trim();
      if (!rawName) {
        return res.status(400).json({ message: 'fileName is required.' });
      }
      if (!req.file?.buffer) {
        return res.status(400).json({ message: 'file is required (multipart field name: file).' });
      }

      const contentTypeHint = String(req.body?.contentType || req.file.mimetype || '').trim();
      const resolvedType = resolveR2ContentType(rawName, contentTypeHint || null);
      const safeName = sanitizeR2UploadFileName(rawName);
      const objectKey = `${R2_ADMIN_JOINING_KEY_PREFIX}${employeeMasterId}/${documentId}/${Date.now()}-${safeName}`;

      const client = getR2S3Client();
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: objectKey,
          Body: req.file.buffer,
          ContentType: resolvedType,
        })
      );

      res.json({ objectKey, bucket, contentType: resolvedType, fileName: safeName });
    } catch (err) {
      const status = Number(err?.status) || 500;
      res.status(status).json({ message: err?.message || 'Upload failed.' });
    }
  }
);

app.post('/api/admin-joining/r2/presign-get', requireAdminPoliciesR2, async (req, res) => {
  try {
    const bucket = getR2BucketName();
    const objectKey = String(req.body?.objectKey || '').trim().replace(/^\/+/, '');
    if (
      !objectKey.startsWith(R2_ADMIN_JOINING_KEY_PREFIX) ||
      objectKey.includes('..') ||
      objectKey.includes('//')
    ) {
      return res.status(400).json({ message: 'Invalid object key.' });
    }

    const downloadName = sanitizeR2UploadFileName(
      String(req.body?.fileName || objectKey.split('/').pop() || 'download').trim() || 'download'
    );
    const asDownload = Boolean(req.body?.download);

    const client = getR2S3Client();
    const getCmd = new GetObjectCommand({
      Bucket: bucket,
      Key: objectKey,
      ...(asDownload ? { ResponseContentDisposition: `attachment; filename="${downloadName}"` } : {}),
    });
    const getUrl = await getSignedUrl(client, getCmd, { expiresIn: R2_PRESIGN_GET_EXPIRES_SEC });
    res.json({ getUrl });
  } catch (err) {
    const status = Number(err?.status) || 500;
    res.status(status).json({ message: err?.message || 'Presign GET failed.' });
  }
});

app.post('/api/admin-joining/r2/delete', requireAdminPoliciesR2, async (req, res) => {
  try {
    const bucket = getR2BucketName();
    const objectKey = String(req.body?.objectKey || '').trim().replace(/^\/+/, '');
    if (
      !objectKey.startsWith(R2_ADMIN_JOINING_KEY_PREFIX) ||
      objectKey.includes('..') ||
      objectKey.includes('//')
    ) {
      return res.status(400).json({ message: 'Invalid object key.' });
    }

    const client = getR2S3Client();
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: objectKey }));
    res.json({ ok: true, objectKey });
  } catch (err) {
    const status = Number(err?.status) || 500;
    res.status(status).json({ message: err?.message || 'Delete failed.' });
  }
});

// Admin → Petty Cash voucher receipts / bills (R2 keys under petty-cash/).
app.post(
  '/api/petty-cash/r2/upload',
  (req, res, next) => {
    r2InvoiceUpload.single('file')(req, res, (err) => {
      if (!err) {
        next();
        return;
      }
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(400).json({ message: `File too large (max ${R2_MAX_ATTACHMENT_BYTES} bytes).` });
        return;
      }
      res.status(400).json({ message: err.message || 'Upload failed.' });
    });
  },
  requirePettyCashR2,
  async (req, res) => {
    try {
      const user = req.user;
      if (!user?.id) {
        return res.status(401).json({ message: 'Invalid or expired session.' });
      }
      const bucket = getR2BucketName();
      const voucherId = sanitizeR2UploadFileName(String(req.body?.voucherId || 'draft').trim() || 'draft');
      const rawName = String(req.body?.fileName || '').trim();
      if (!rawName) {
        return res.status(400).json({ message: 'fileName is required.' });
      }
      if (!req.file?.buffer) {
        return res.status(400).json({ message: 'file is required (multipart field name: file).' });
      }

      const contentTypeHint = String(req.body?.contentType || req.file.mimetype || '').trim();
      const resolvedType = resolveR2ContentType(rawName, contentTypeHint || null);
      const safeName = sanitizeR2UploadFileName(rawName);
      const objectKey = `${R2_PETTY_CASH_KEY_PREFIX}${user.id}/${voucherId}/${Date.now()}-${safeName}`;

      const client = getR2S3Client();
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: objectKey,
          Body: req.file.buffer,
          ContentType: resolvedType,
        })
      );

      res.json({ objectKey, bucket, contentType: resolvedType, fileName: safeName });
    } catch (err) {
      const status = Number(err?.status) || 500;
      res.status(status).json({ message: err?.message || 'Upload failed.' });
    }
  }
);

app.post('/api/petty-cash/r2/presign-get', requirePettyCashR2, async (req, res) => {
  try {
    const bucket = getR2BucketName();
    const objectKey = String(req.body?.objectKey || '').trim().replace(/^\/+/, '');
    if (
      !objectKey.startsWith(R2_PETTY_CASH_KEY_PREFIX) ||
      objectKey.includes('..') ||
      objectKey.includes('//')
    ) {
      return res.status(400).json({ message: 'Invalid object key.' });
    }

    const downloadName = sanitizeR2UploadFileName(
      String(req.body?.fileName || objectKey.split('/').pop() || 'download').trim() || 'download'
    );
    const asDownload = Boolean(req.body?.download);

    const client = getR2S3Client();
    const getCmd = new GetObjectCommand({
      Bucket: bucket,
      Key: objectKey,
      ...(asDownload ? { ResponseContentDisposition: `attachment; filename="${downloadName}"` } : {}),
    });
    const getUrl = await getSignedUrl(client, getCmd, { expiresIn: R2_PRESIGN_GET_EXPIRES_SEC });
    res.json({ getUrl });
  } catch (err) {
    const status = Number(err?.status) || 500;
    res.status(status).json({ message: err?.message || 'Presign GET failed.' });
  }
});

app.post('/api/petty-cash/r2/delete', requirePettyCashR2, async (req, res) => {
  try {
    const bucket = getR2BucketName();
    const objectKey = String(req.body?.objectKey || '').trim().replace(/^\/+/, '');
    if (
      !objectKey.startsWith(R2_PETTY_CASH_KEY_PREFIX) ||
      objectKey.includes('..') ||
      objectKey.includes('//')
    ) {
      return res.status(400).json({ message: 'Invalid object key.' });
    }

    const client = getR2S3Client();
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: objectKey }));
    res.json({ ok: true, objectKey });
  } catch (err) {
    const status = Number(err?.status) || 500;
    res.status(status).json({ message: err?.message || 'Delete failed.' });
  }
});

/** Personal letters (birthday / wedding anniversary cards) — Admin / HR. */
app.post('/api/admin/personal-letters/run', requireHrOrAdmin, async (req, res) => {
  try {
    const serviceKey = getSupabaseServiceRoleKeyForServer();
    const supabaseUrl = getSupabaseUrlForServer();
    if (!serviceKey || !supabaseUrl) {
      return res.status(500).json({ message: 'Server is missing Supabase service settings.' });
    }
    const svc = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
    const out = await runPersonalLetterCards(svc, {
      getR2Client: getR2S3Client,
      getR2Bucket: getR2BucketName,
    });
    res.json({ ok: true, ...out });
  } catch (err) {
    console.error('[personal-letters] manual run failed:', err?.message || err);
    const status = Number(err?.status) || 500;
    res.status(status).json({ message: err?.message || 'Could not generate personal letters.' });
  }
});

app.get('/api/admin/personal-letters/:id/image', requireHrOrAdmin, async (req, res) => {
  try {
    const id = String(req.params?.id || '').trim();
    if (!id) return res.status(400).json({ message: 'Letter id is required.' });

    const serviceKey = getSupabaseServiceRoleKeyForServer();
    const supabaseUrl = getSupabaseUrlForServer();
    if (!serviceKey || !supabaseUrl) {
      return res.status(500).json({ message: 'Server is missing Supabase service settings.' });
    }
    const svc = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
    const { data: row, error } = await svc.from(PERSONAL_LETTERS_TABLE).select('*').eq('id', id).maybeSingle();
    if (error) throw error;
    if (!row) return res.status(404).json({ message: 'Personal letter not found.' });

    const download = String(req.query?.download || '') === '1' || String(req.query?.download || '').toLowerCase() === 'true';
    const fileName = String(row.file_name || `${row.employee_full_name || 'card'}.jpg`).replace(/[^\w.\- ()]+/g, '_');

    const disposition = `${download ? 'attachment' : 'inline'}; filename="${fileName}"`;

    // Prefer R2 stream (same-origin proxy — no browser CORS). Fall back to
    // composing from on-disk templates when the object is missing.
    const objectKey = String(row.object_key || '').trim().replace(/^\/+/, '');
    if (objectKey.startsWith(R2_ADMIN_PERSONAL_LETTERS_KEY_PREFIX)) {
      try {
        const client = getR2S3Client();
        const bucket = getR2BucketName();
        const out = await client.send(
          new GetObjectCommand({
            Bucket: bucket,
            Key: objectKey,
          })
        );
        res.setHeader('Content-Type', out.ContentType || 'image/jpeg');
        res.setHeader('Content-Disposition', disposition);
        res.setHeader('Cache-Control', 'private, max-age=300');
        if (out.ContentLength != null) {
          res.setHeader('Content-Length', String(out.ContentLength));
        }
        const body = out.Body;
        if (body && typeof body.transformToByteArray === 'function') {
          const bytes = await body.transformToByteArray();
          return res.send(Buffer.from(bytes));
        }
        if (body && typeof body.pipe === 'function') {
          body.on('error', (streamErr) => {
            console.warn('[personal-letters] R2 stream failed:', streamErr?.message || streamErr);
            if (!res.headersSent) res.status(500).end();
            else res.destroy(streamErr);
          });
          return body.pipe(res);
        }
      } catch (r2Err) {
        console.warn('[personal-letters] R2 open failed, regenerating:', r2Err?.message || r2Err);
      }
    }

    const buffer = await renderStoredPersonalLetter(row);
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Content-Disposition', disposition);
    res.setHeader('Cache-Control', 'private, max-age=60');
    return res.send(buffer);
  } catch (err) {
    console.error('[personal-letters] image failed:', err?.message || err);
    const status = Number(err?.status) || 500;
    res.status(status).json({ message: err?.message || 'Could not open the greeting card.' });
  }
});

app.get('/api/commercial-po/f/:code', async (req, res) => {
  try {
    pruneCommercialPoShareLinks();
    const code = String(req.params?.code || '').trim();
    const entry = commercialPoShareLinks.get(code);
    if (!entry || entry.expiresAt <= Date.now()) {
      commercialPoShareLinks.delete(code);
      return res.status(404).type('html').send('<!doctype html><p>This share link has expired or is invalid.</p>');
    }

    const bucket = getR2BucketName();
    assertCommercialPoObjectKeyAllowed(entry.objectKey);
    const client = getR2S3Client();
    const getCmd = new GetObjectCommand({ Bucket: bucket, Key: entry.objectKey });
    const getUrl = await getSignedUrl(client, getCmd, { expiresIn: R2_PRESIGN_GET_EXPIRES_SEC });
    return res.redirect(302, getUrl);
  } catch (err) {
    const status = Number(err?.status) || 500;
    res.status(status).type('html').send(`<!doctype html><p>${err?.message || 'Could not open file.'}</p>`);
  }
});

function logEnvSourceDiagnostics() {
  const trackedKeys = [
    'SUPABASE_URL', 'VITE_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY',
    'ERP_ENV', 'CORS_ORIGINS',
  ];
  const lines = trackedKeys
    .filter((k) => _envSourceMap[k])
    .map((k) => {
      const val = k.includes('KEY') ? '***' : normalizeEnvValue(process.env[k]).slice(0, 60);
      return `  ${k} = ${val} (from ${_envSourceMap[k]})`;
    });
  if (lines.length) {
    // eslint-disable-next-line no-console
    console.log(`[server] Env source trace:\n${lines.join('\n')}`);
  }
}

function warnIfSupabaseEnvMisaligned() {
  const supabaseUrl = getSupabaseUrlForServer();
  const svcKey = getSupabaseServiceRoleKeyForServer();
  const projectRef = getSupabaseProjectRefFromUrl(supabaseUrl);
  const serviceRoleOk = isSupabaseServiceRoleKey(svcKey);
  const warning = buildSupabaseEnvWarning(projectRef, serviceRoleOk);
  if (!warning) return;
  // eslint-disable-next-line no-console
  console.warn(`[server] Supabase env notice (API stays up): ${warning}`);
}

/** API clients expect JSON — never leak Express HTML 500 pages into the ERP UI. */
app.use((err, req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  const status = Number(err?.status || err?.statusCode) || 500;
  const raw = String(err?.message || '').trim();
  const isCors = /cors/i.test(raw);
  let message;
  if (isCors) {
    message =
      'This page is not allowed to reach the file server from the current address. Open the ERP from the usual company URL and try again.';
  } else if (status >= 500) {
    message = IS_PRODUCTION
      ? 'Something went wrong on the server. Please try again.'
      : raw || 'Internal Server Error';
  } else {
    message = raw || 'Request failed.';
  }
  if (status >= 500) {
    // eslint-disable-next-line no-console
    console.error('[server] Unhandled API error:', err?.stack || err?.message || err);
  }
  res.status(status).json({ error: message, message });
});

const httpServer = app.listen(PORT, '0.0.0.0', () => {
  // eslint-disable-next-line no-console
  console.log(`Whitebooks proxy listening on port ${PORT}`);

  logEnvSourceDiagnostics();

  const svcKey = getSupabaseServiceRoleKeyForServer();
  // eslint-disable-next-line no-console
  console.log(
    `[server] Supabase URL: ${getSupabaseUrlForServer() ? 'set' : 'MISSING'}; service_role key: ${
      isSupabaseServiceRoleKey(svcKey) ? 'ok' : 'MISSING or not service_role — authenticated /api/admin/* will fail session checks'
    }`
  );
  const supabaseRef = getSupabaseProjectRefFromUrl(getSupabaseUrlForServer());
  const erpEnvLabel = String(process.env.ERP_ENV || '').toLowerCase();
  if (supabaseRef) {
    // eslint-disable-next-line no-console
    console.log(`[server] Supabase project: ${supabaseRef}${erpEnvLabel === 'staging' ? ' (staging)' : ''}`);
  }

  warnIfSupabaseEnvMisaligned();
  try {
    const etime = etimeCfg(getRequiredEnv);
    // eslint-disable-next-line no-console
    console.log(`[server] eTimeOffice: configured (${etime.punchEndpoint})`);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(`[server] eTimeOffice: NOT configured — ${err?.message || err}`);
  }
  startAttendanceSyncCron({
    getRequiredEnv,
    getSupabaseUrl: getSupabaseUrlForServer,
    getServiceKey: getSupabaseServiceRoleKeyForServer,
  });
  startAdminRecruitmentAutomation({
    runAutomation: adminRecruitment.runAutomation,
    getServiceKey: getSupabaseServiceRoleKeyForServer,
  });
  startPayrollMisAlerts({
    getSupabaseUrl: getSupabaseUrlForServer,
    getServiceKey: getSupabaseServiceRoleKeyForServer,
  });
  startProbationReviewReminders({
    getSupabaseUrl: getSupabaseUrlForServer,
    getServiceKey: getSupabaseServiceRoleKeyForServer,
  });
  startPersonalLetterCards({
    getSupabaseUrl: getSupabaseUrlForServer,
    getServiceKey: getSupabaseServiceRoleKeyForServer,
    getR2Client: getR2S3Client,
    getR2Bucket: getR2BucketName,
  });
});

httpServer.on('error', (err) => {
  // eslint-disable-next-line no-console
  console.error(`API server failed on port ${PORT}:`, err?.message || err);
  if (err?.code === 'EADDRINUSE') {
    // eslint-disable-next-line no-console
    console.error('Port already in use. Stop the other process or change SERVER_PORT in .env.server.');
  }
  process.exit(1);
});

