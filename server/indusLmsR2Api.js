/**
 * Indus LMS file uploads — browser → Express → Cloudflare R2.
 * Keys: lms/<courseId>/<kind>/<timestamp>-filename
 */
import multer from 'multer';
import { PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const KEY_PREFIX = 'lms/';
const MAX_BYTES = 100 * 1024 * 1024;
const PRESIGN_GET_EXPIRES_SEC = 600;

const ALLOWED_EXT = new Set([
  'pdf',
  'jpg',
  'jpeg',
  'png',
  'webp',
  'gif',
  'mp4',
  'webm',
  'docx',
  'doc',
  'xlsx',
  'xls',
  'csv',
]);
const EXT_TO_CONTENT_TYPE = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  mp4: 'video/mp4',
  webm: 'video/webm',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  doc: 'application/msword',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  csv: 'text/csv',
};

function sanitizeFileName(name) {
  return String(name || 'file')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 120);
}

function fileExt(name) {
  const m = String(name || '')
    .toLowerCase()
    .match(/\.([a-z0-9]+)$/);
  return m ? m[1] : '';
}

function isUuidLike(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    String(value || '').trim()
  );
}

function resolveContentType(fileName, contentType) {
  const ext = fileExt(fileName);
  if (!ALLOWED_EXT.has(ext)) {
    const err = new Error(`File type not allowed. Allowed: ${[...ALLOWED_EXT].join(', ')}`);
    err.status = 400;
    throw err;
  }
  const trimmed = String(contentType || '')
    .trim()
    .toLowerCase();
  if (trimmed && trimmed !== 'application/octet-stream') return trimmed;
  return EXT_TO_CONTENT_TYPE[ext] || 'application/octet-stream';
}

function normalizeObjectKey(raw) {
  return String(raw || '')
    .trim()
    .replace(/^\/+/, '');
}

function assertLmsKey(objectKey) {
  if (!objectKey.startsWith(KEY_PREFIX) || objectKey.includes('..') || objectKey.includes('//')) {
    const err = new Error('Invalid object key.');
    err.status = 400;
    throw err;
  }
}

/**
 * @param {import('express').Express} app
 * @param {{ requireAuth: Function, requireIndusLmsAdmin: Function, requireIndusLmsLearner: Function, getR2Client: Function, getR2Bucket: Function, createServiceClient: Function }} deps
 */
export function registerIndusLmsR2Routes(
  app,
  {
    requireAuth,
    requireIndusLmsAdmin,
    requireIndusLmsLearner,
    getR2Client,
    getR2Bucket,
    createServiceClient,
  }
) {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_BYTES },
  });

  async function userCanAccessCourseObject(req, objectKey) {
    if (!objectKey.startsWith(KEY_PREFIX)) return false;
    const parts = objectKey.split('/');
    const courseId = parts[1];
    if (!isUuidLike(courseId)) return false;
    const db = createServiceClient();
    const { data: assignment } = await db
      .schema('lms')
      .from('course_assignments')
      .select('id')
      .eq('course_id', courseId)
      .eq('user_id', req.user.id)
      .neq('status', 'revoked')
      .maybeSingle();
    return Boolean(assignment);
  }

  app.post(
    '/api/lms/r2/upload',
    (req, res, next) => {
      upload.single('file')(req, res, (err) => {
        if (!err) {
          next();
          return;
        }
        if (err.code === 'LIMIT_FILE_SIZE') {
          res.status(400).json({ message: `File too large (max ${Math.round(MAX_BYTES / (1024 * 1024))} MB).` });
          return;
        }
        res.status(400).json({ message: err.message || 'Upload failed.' });
      });
    },
    requireAuth,
    requireIndusLmsAdmin,
    async (req, res) => {
      try {
        const courseId = String(req.body?.courseId || '').trim() || 'shared';
        if (courseId !== 'shared' && !isUuidLike(courseId)) {
          return res.status(400).json({ message: 'courseId must be a UUID or "shared".' });
        }
        const kind = String(req.body?.kind || 'content')
          .trim()
          .replace(/[^a-z0-9_-]+/gi, '-')
          .slice(0, 40) || 'content';
        const rawName = String(req.body?.fileName || req.file?.originalname || '').trim();
        if (!rawName) return res.status(400).json({ message: 'fileName is required.' });
        if (!req.file?.buffer) {
          return res.status(400).json({ message: 'file is required (multipart field name: file).' });
        }

        const contentTypeHint = String(req.body?.contentType || req.file.mimetype || '').trim();
        const resolvedType = resolveContentType(rawName, contentTypeHint || null);
        const safeName = sanitizeFileName(rawName);
        const objectKey = `${KEY_PREFIX}${courseId}/${kind}/${Date.now()}-${safeName}`;
        const bucket = getR2Bucket();
        const client = getR2Client();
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

  app.post('/api/lms/r2/presign-get', requireAuth, requireIndusLmsLearner, async (req, res) => {
    try {
      const objectKey = normalizeObjectKey(req.body?.objectKey);
      assertLmsKey(objectKey);

      // Admins can always presign; learners only for assigned course content.
      const { hasIndusLmsAdminAccess } = await import('./authMiddleware.js');
      const isAdmin = hasIndusLmsAdminAccess({ profile: req.profile });
      if (!isAdmin) {
        const ok = await userCanAccessCourseObject(req, objectKey);
        if (!ok) return res.status(403).json({ message: 'You do not have access to this file.' });
      }

      const bucket = getR2Bucket();
      const client = getR2Client();
      const download = Boolean(req.body?.download);
      const fileName = String(req.body?.fileName || '').trim();
      const commandInput = { Bucket: bucket, Key: objectKey };
      if (download) {
        const safe = sanitizeFileName(fileName || objectKey.split('/').pop() || 'download');
        commandInput.ResponseContentDisposition = `attachment; filename="${safe}"`;
      }
      const getUrl = await getSignedUrl(client, new GetObjectCommand(commandInput), {
        expiresIn: PRESIGN_GET_EXPIRES_SEC,
      });
      res.json({ getUrl, expiresIn: PRESIGN_GET_EXPIRES_SEC });
    } catch (err) {
      const status = Number(err?.status) || 500;
      res.status(status).json({ message: err?.message || 'Could not create download link.' });
    }
  });

  app.post('/api/lms/r2/delete', requireAuth, requireIndusLmsAdmin, async (req, res) => {
    try {
      const objectKey = normalizeObjectKey(req.body?.objectKey);
      assertLmsKey(objectKey);
      const bucket = getR2Bucket();
      const client = getR2Client();
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: objectKey }));
      res.json({ ok: true });
    } catch (err) {
      const status = Number(err?.status) || 500;
      res.status(status).json({ message: err?.message || 'Delete failed.' });
    }
  });
}
