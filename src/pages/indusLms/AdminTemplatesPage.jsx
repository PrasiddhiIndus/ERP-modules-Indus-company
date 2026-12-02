import { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import {
  DenseTable,
  FormField,
  InlineAlert,
  Modal,
  PrimaryButton,
  SecondaryButton,
  SectionCard,
  TinyInput,
  TinySelect,
} from '../../components/erpUi';
import { useAuth } from '../../contexts/AuthContext';
import { canOpenLmsAdmin, MY_LEARNING } from './lmsAccess';
import { lmsAdmin } from './lmsApi';

export default function AdminTemplatesPage() {
  const { userProfile } = useAuth();
  const [templates, setTemplates] = useState([]);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    name: '',
    theme_key: 'classic',
    primary_color: '#0f766e',
    accent_color: '#134e4a',
    title_text: 'Certificate of Completion',
    subtitle_text: 'This is to certify that',
    body_text: 'has successfully completed the course',
    signatory_name: '',
    signatory_title: '',
  });

  const load = async () => {
    try {
      const data = await lmsAdmin.listTemplates();
      setTemplates(data.templates || []);
    } catch (err) {
      setError(err.message);
    }
  };

  useEffect(() => {
    if (!canOpenLmsAdmin(userProfile)) return;
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userProfile?.id]);

  if (!canOpenLmsAdmin(userProfile)) return <Navigate to={MY_LEARNING} replace />;

  const create = async () => {
    try {
      await lmsAdmin.createTemplate(form);
      setOpen(false);
      await load();
    } catch (err) {
      setError(err.message);
    }
  };

  const columns = [
    { key: 'name', label: 'Name' },
    { key: 'theme', label: 'Theme' },
    {
      key: 'colors',
      label: 'Colours',
      render: (t) => (
        <span className="inline-flex items-center gap-1">
          <span className="inline-block w-3 h-3 rounded-sm border" style={{ background: t.primary_color }} />
          <span className="inline-block w-3 h-3 rounded-sm border" style={{ background: t.accent_color }} />
        </span>
      ),
    },
    {
      key: 'signatory',
      label: 'Signatory',
      render: (t) => t.signatory_name || '—',
    },
    {
      key: 'active',
      label: 'Active',
      render: (t) => (t.is_active ? 'Yes' : 'No'),
    },
  ];

  const rows = templates.map((t) => ({
    id: t.id,
    name: t.name,
    theme: t.theme_key,
    primary_color: t.primary_color,
    accent_color: t.accent_color,
    signatory_name: t.signatory_name,
    is_active: t.is_active,
  }));

  return (
    <div className="space-y-4">
      {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}
      <SectionCard
        title="Certificate themes"
        right={
          <PrimaryButton type="button" onClick={() => setOpen(true)}>
            New theme
          </PrimaryButton>
        }
      >
        <p className="text-xs text-ink-muted mb-3">
          Theme layout and colours are fixed. Learner name, course name, and best score % are filled in automatically
          when a certificate is issued or updated after a better retake.
        </p>
        <DenseTable columns={columns} rows={rows} />
      </SectionCard>

      <Modal open={open} onClose={() => setOpen(false)} title="New certificate theme">
        <div className="space-y-3">
          <FormField label="Name">
            <TinyInput value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </FormField>
          <FormField label="Theme">
            <TinySelect value={form.theme_key} onChange={(e) => setForm({ ...form, theme_key: e.target.value })}>
              <option value="classic">Classic</option>
              <option value="modern">Modern</option>
              <option value="formal">Formal</option>
            </TinySelect>
          </FormField>
          <div className="grid grid-cols-2 gap-2">
            <FormField label="Primary colour">
              <TinyInput
                type="color"
                value={form.primary_color}
                onChange={(e) => setForm({ ...form, primary_color: e.target.value })}
              />
            </FormField>
            <FormField label="Accent colour">
              <TinyInput
                type="color"
                value={form.accent_color}
                onChange={(e) => setForm({ ...form, accent_color: e.target.value })}
              />
            </FormField>
          </div>
          <FormField label="Title text">
            <TinyInput value={form.title_text} onChange={(e) => setForm({ ...form, title_text: e.target.value })} />
          </FormField>
          <FormField label="Signatory name">
            <TinyInput
              value={form.signatory_name}
              onChange={(e) => setForm({ ...form, signatory_name: e.target.value })}
            />
          </FormField>
          <FormField label="Signatory title">
            <TinyInput
              value={form.signatory_title}
              onChange={(e) => setForm({ ...form, signatory_title: e.target.value })}
            />
          </FormField>
          <p className="text-xs text-ink-muted">
            Dynamic fields (not edited here): learner name, course name, best percentage.
          </p>
          <div className="flex justify-end gap-2">
            <SecondaryButton type="button" onClick={() => setOpen(false)}>
              Cancel
            </SecondaryButton>
            <PrimaryButton type="button" disabled={!form.name.trim()} onClick={create}>
              Create
            </PrimaryButton>
          </div>
        </div>
      </Modal>
    </div>
  );
}