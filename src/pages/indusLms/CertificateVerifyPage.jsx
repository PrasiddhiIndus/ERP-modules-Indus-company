import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { verifyCertificate } from './lmsApi';

export default function CertificateVerifyPage() {
  const { number } = useParams();
  const [state, setState] = useState({ loading: true, error: '', cert: null });

  useEffect(() => {
    (async () => {
      try {
        const data = await verifyCertificate(number);
        setState({ loading: false, error: '', cert: data.certificate });
      } catch (err) {
        setState({ loading: false, error: err.message || 'Not found', cert: null });
      }
    })();
  }, [number]);

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white shadow-sm p-6">
        <h1 className="text-xl font-semibold text-slate-900">Certificate verification</h1>
        <p className="mt-1 text-sm text-slate-500">Indus LMS · public verification</p>

        {state.loading ? <p className="mt-6 text-sm text-slate-500">Checking…</p> : null}
        {state.error ? <p className="mt-6 text-sm text-red-600">{state.error}</p> : null}
        {state.cert ? (
          <dl className="mt-6 space-y-3 text-sm">
            <div>
              <dt className="text-slate-500">Status</dt>
              <dd className="font-semibold text-emerald-700">Valid</dd>
            </div>
            <div>
              <dt className="text-slate-500">Certificate number</dt>
              <dd className="font-mono">{state.cert.certificate_number}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Learner</dt>
              <dd>{state.cert.learner_name}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Course</dt>
              <dd>{state.cert.course_title}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Best score</dt>
              <dd>{state.cert.best_percent}%</dd>
            </div>
            <div>
              <dt className="text-slate-500">Last updated</dt>
              <dd>{new Date(state.cert.updated_at || state.cert.issued_at).toLocaleString()}</dd>
            </div>
          </dl>
        ) : null}
      </div>
    </div>
  );
}
