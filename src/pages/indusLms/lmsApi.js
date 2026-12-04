import { fetchApiWithAuth, apiUrl } from '../../lib/apiBase';
import { supabase } from '../../lib/supabase';
import { getAdminApiAccessToken } from '../../lib/userManagementAuthToken';

async function lmsFetch(path, options = {}) {
  const res = await fetchApiWithAuth(path, options);
  if (!res.ok) {
    throw new Error(res.error || res.data?.message || `Request failed (${res.status})`);
  }
  return res.data;
}

export const lmsAdmin = {
  listCourses: () => lmsFetch('/api/lms/admin/courses'),
  createCourse: (body) =>
    lmsFetch('/api/lms/admin/courses', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  getCourse: (courseId) => lmsFetch(`/api/lms/admin/courses/${courseId}`),
  updateCourse: (courseId, body) =>
    lmsFetch(`/api/lms/admin/courses/${courseId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  duplicateCourse: (courseId) =>
    lmsFetch(`/api/lms/admin/courses/${courseId}/duplicate`, { method: 'POST' }),
  deleteCourse: (courseId) => lmsFetch(`/api/lms/admin/courses/${courseId}`, { method: 'DELETE' }),
  createLesson: (courseId, body) =>
    lmsFetch(`/api/lms/admin/courses/${courseId}/lessons`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  updateLesson: (lessonId, body) =>
    lmsFetch(`/api/lms/admin/lessons/${lessonId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  reorderLessons: (courseId, lessonIds) =>
    lmsFetch(`/api/lms/admin/courses/${courseId}/lessons/reorder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lessonIds }),
    }),
  deleteLesson: (lessonId) => lmsFetch(`/api/lms/admin/lessons/${lessonId}`, { method: 'DELETE' }),
  addReferenceDoc: (courseId, body) =>
    lmsFetch(`/api/lms/admin/courses/${courseId}/reference-docs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  deleteReferenceDoc: (docId) => lmsFetch(`/api/lms/admin/reference-docs/${docId}`, { method: 'DELETE' }),
  createQuestion: (courseId, body) =>
    lmsFetch(`/api/lms/admin/courses/${courseId}/questions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  updateQuestion: (questionId, body) =>
    lmsFetch(`/api/lms/admin/questions/${questionId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  deleteQuestion: (questionId) => lmsFetch(`/api/lms/admin/questions/${questionId}`, { method: 'DELETE' }),
  importQuestions: (courseId, rows) =>
    lmsFetch(`/api/lms/admin/courses/${courseId}/questions/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rows }),
    }),
  downloadImportTemplate: async () => {
    const token = await getAdminApiAccessToken(supabase);
    const res = await fetch(apiUrl('/api/lms/admin/questions/import-template'), {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error('Could not download template.');
    return res.blob();
  },
  saveExam: (courseId, body) =>
    lmsFetch(`/api/lms/admin/courses/${courseId}/exam`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  assignUsers: (courseId, body) =>
    lmsFetch(`/api/lms/admin/courses/${courseId}/assignments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  revokeAssignment: (assignmentId) =>
    lmsFetch(`/api/lms/admin/assignments/${assignmentId}`, { method: 'DELETE' }),
  searchUsers: (q) => lmsFetch(`/api/lms/admin/users?q=${encodeURIComponent(q || '')}`),
  report: (courseId) => lmsFetch(`/api/lms/admin/courses/${courseId}/report`),
  listTemplates: () => lmsFetch('/api/lms/admin/certificate-templates'),
  createTemplate: (body) =>
    lmsFetch('/api/lms/admin/certificate-templates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  updateTemplate: (id, body) =>
    lmsFetch(`/api/lms/admin/certificate-templates/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
};

export const lmsLearner = {
  myCourses: () => lmsFetch('/api/lms/my/courses'),
  getCourse: (courseId) => lmsFetch(`/api/lms/my/courses/${courseId}`),
  saveProgress: (lessonId, body) =>
    lmsFetch(`/api/lms/my/lessons/${lessonId}/progress`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  startExam: (examId) => lmsFetch(`/api/lms/my/exams/${examId}/start`, { method: 'POST' }),
  saveAnswers: (attemptId, answers) =>
    lmsFetch(`/api/lms/my/attempts/${attemptId}/answers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ answers }),
    }),
  submitExam: (attemptId, answers) =>
    lmsFetch(`/api/lms/my/attempts/${attemptId}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ answers }),
    }),
  getAttempt: (attemptId) => lmsFetch(`/api/lms/my/attempts/${attemptId}`),
  downloadCertificatePdf: async (courseId) => {
    const token = await getAdminApiAccessToken(supabase);
    const res = await fetch(apiUrl(`/api/lms/my/certificates/${courseId}/pdf`), {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.message || 'Could not download certificate.');
    }
    return res.blob();
  },
};

export async function verifyCertificate(number) {
  const res = await fetch(apiUrl(`/api/lms/certificates/verify/${encodeURIComponent(number)}`));
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || 'Certificate not found.');
  return data;
}
