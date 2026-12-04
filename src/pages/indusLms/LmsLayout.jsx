import { NavLink, Navigate, Outlet } from 'react-router-dom';
import { Award, BookOpen, LayoutDashboard, GraduationCap } from 'lucide-react';
import { PageShell } from '../../components/erpUi';
import { useAuth } from '../../contexts/AuthContext';
import { canOpenLmsAdmin, LMS_BASE, MY_LEARNING, resolveLmsAccess } from './lmsAccess';

const tabClass = ({ isActive }) =>
  `inline-flex h-9 items-center gap-2 px-3.5 rounded-md text-sm font-medium border transition-colors ${
    isActive
      ? 'bg-accent text-white border-accent'
      : 'bg-surface-sunken text-ink-secondary hover:bg-surface border-border'
  }`;

export default function LmsLayout() {
  const { userProfile } = useAuth();
  const access = resolveLmsAccess(userProfile);

  if (!canOpenLmsAdmin(userProfile) && !access.learn) {
    return <Navigate to="/app/dashboard" replace />;
  }

  const tabs = [
    access.pages.courses && { to: LMS_BASE, label: 'Courses', icon: LayoutDashboard, end: true },
    access.pages.templates && { to: `${LMS_BASE}/templates`, label: 'Certificates', icon: Award },
    { to: MY_LEARNING, label: 'My Learning', icon: GraduationCap },
  ].filter(Boolean);

  return (
    <PageShell>
      <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
        <div className="min-w-0 flex items-start gap-3">
          <span className="inline-flex h-10 w-10 items-center justify-center rounded-lg bg-accent-soft text-accent border border-accent-border/40 shrink-0">
            <BookOpen className="w-5 h-5" />
          </span>
          <div>
            <h1 className="type-page-title text-ink">Indus LMS</h1>
            <p className="type-meta text-ink-secondary mt-1">
              Create a course, teach each module, then certify with a locked exam.
            </p>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap gap-2 mb-4 print:hidden">
        {tabs.map((t) => (
          <NavLink key={t.to} to={t.to} end={Boolean(t.end)} className={tabClass}>
            <t.icon className="w-3.5 h-3.5" />
            {t.label}
          </NavLink>
        ))}
      </div>

      <Outlet context={{ access }} />
    </PageShell>
  );
}
