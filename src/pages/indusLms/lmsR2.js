import { supabase } from '../../lib/supabase';
import { apiUrl } from '../../lib/apiBase';
import { getAdminApiAccessToken } from '../../lib/userManagementAuthToken';

const PREFIX = 'lms/';

async function lmsR2Fetch(subpath, init = {}) {
  let token = await getAdminApiAccessToken(supabase);
  if (!token) throw new Error('You must be signed in to manage LMS files.');

  const doFetch = (accessToken) =>
    fetch(apiUrl(`/api/lms/r2${subpath}`), {
      ...init,
      cache: 'no-store',
      headers: {
        ...(init.headers || {}),
        Authorization: `Bearer ${accessToken}`,
      },
    });

  let res = await doFetch(token);
  if (res.status === 401) {
    const refreshed = await getAdminApiAccessToken(supabase, { forceRefresh: true });
    if (refreshed && refreshed !== token) res = await doFetch(refreshed);
  }
  return res;
}

async function readJsonSafe(res) {
  const text = await res.text().catch(() => '');
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { message: text.slice(0, 180) };
  }
}

export async function uploadLmsFileToR2({ file, courseId, kind = 'content', onProgress } = {}) {
  const formData = new FormData();
  formData.append('courseId', String(courseId || 'shared'));
  formData.append('kind', String(kind || 'content'));
  formData.append('fileName', file.name);
  if (file.type) formData.append('contentType', file.type);
  formData.append('file', file);

  // XMLHttpRequest for upload progress
  const token = await getAdminApiAccessToken(supabase);
  if (!token) throw new Error('You must be signed in to upload.');

  const body = await new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', apiUrl('/api/lms/r2/upload'));
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && typeof onProgress === 'function') {
        onProgress(Math.round((e.loaded / e.total) * 100));
      }
    };
    xhr.onload = () => {
      let parsed = {};
      try {
        parsed = JSON.parse(xhr.responseText || '{}');
      } catch {
        parsed = { message: xhr.responseText?.slice(0, 180) };
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(parsed);
      else reject(new Error(parsed.message || `Upload failed (${xhr.status}).`));
    };
    xhr.onerror = () => reject(new Error('Upload network error.'));
    xhr.send(formData);
  });

  if (!body.objectKey) throw new Error('Upload response missing file location.');
  return { objectKey: String(body.objectKey), contentType: body.contentType };
}

export async function presignLmsR2Get(objectKey, { download = false, fileName } = {}) {
  const key = String(objectKey || '')
    .trim()
    .replace(/^\/+/, '');
  if (!key.startsWith(PREFIX)) throw new Error('Invalid LMS file key.');
  const res = await lmsR2Fetch('/presign-get', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ objectKey: key, download: Boolean(download), ...(fileName ? { fileName } : {}) }),
  });
  const body = await readJsonSafe(res);
  if (!res.ok) throw new Error(body.message || `Download link failed (${res.status}).`);
  if (!body.getUrl) throw new Error('Download link was not returned.');
  return body.getUrl;
}

export async function deleteLmsR2Object(objectKey) {
  const key = String(objectKey || '')
    .trim()
    .replace(/^\/+/, '');
  if (!key.startsWith(PREFIX)) return true;
  const res = await lmsR2Fetch('/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ objectKey: key }),
  });
  const body = await readJsonSafe(res);
  if (!res.ok) throw new Error(body.message || `Delete failed (${res.status}).`);
  return true;
}
