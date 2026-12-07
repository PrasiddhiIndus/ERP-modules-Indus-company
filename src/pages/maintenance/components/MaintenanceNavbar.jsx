import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useNavAccess } from '../../../hooks/useNavAccess';
import {
  LayoutDashboard,
  FileText,
  DollarSign,
  Calendar,
  Users,
  Package,
  ShoppingCart,
  MapPin,
  Receipt,
  BarChart3,
} from 'lucide-react';

const NAV_ITEMS = [
  { path: '/app/maintenance', icon: LayoutDashboard, label: 'Dashboard', end: true },
  { path: '/app/maintenance/enquiry-master', icon: FileText, label: 'Enquiry Master' },
  { path: '/app/maintenance/quotation-tracker', icon: DollarSign, label: 'Quotation Tracker' },
  { path: '/app/maintenance/follow-up-planner', icon: Calendar, label: 'Follow-up Planner' },
  { path: '/app/maintenance/client-master', icon: Users, label: 'Client Master' },
  { path: '/app/maintenance/product-catalog', icon: Package, label: 'Product Catalog' },
  { path: '/app/maintenance/purchase-orders', icon: ShoppingCart, label: 'Purchase Orders' },
  { path: '/app/maintenance/mm-po-entry', icon: FileText, label: 'M&M PO Entry' },
  { path: '/app/maintenance/expo-seminar', icon: MapPin, label: 'Expo & Seminar' },
  { path: '/app/maintenance/gst-upload', icon: Receipt, label: 'GST Documents' },
  { path: '/app/maintenance/reports-analytics', icon: BarChart3, label: 'Reports & Analytics' },
];

/** Normalize trailing slash so `/app/maintenance/` matches Dashboard only. */
function normalizePath(pathname) {
  const p = String(pathname || '');
  if (p.length > 1 && p.endsWith('/')) return p.slice(0, -1);
  return p;
}

function pathMatchesItem(pathname, item) {
  if (item.end) return pathname === item.path;
  return pathname === item.path || pathname.startsWith(`${item.path}/`);
}

/**
 * Exactly one active tab: prefer the longest matching path so Dashboard
 * (`/app/maintenance`) never stays lit alongside a nested Maintenance page.
 */
function resolveActivePath(pathname, items) {
  const path = normalizePath(pathname);
  let best = null;
  for (const item of items) {
    if (!pathMatchesItem(path, item)) continue;
    if (!best || item.path.length > best.length) best = item.path;
  }
  return best;
}

const MaintenanceNavbar = () => {
  const location = useLocation();
  const { canSeePath } = useNavAccess();
  const visibleItems = NAV_ITEMS.filter((item) => canSeePath(item.path));
  const activePath = resolveActivePath(location.pathname, visibleItems);

  return (
    <div className="mb-6 rounded-b-xl border-b border-slate-200/90 bg-white shadow-sm ring-1 ring-slate-900/[0.04]">
      <style>{`
        .mt-module-nav::-webkit-scrollbar { display: none; }
        .mt-module-nav { -ms-overflow-style: none; scrollbar-width: none; -webkit-overflow-scrolling: touch; }
      `}</style>
      <div className="px-3 py-2.5 sm:px-6 sm:py-3.5">
        <nav
          className="mt-module-nav flex items-center gap-1 overflow-x-auto pb-0.5 sm:gap-1.5"
          aria-label="Maintenance"
        >
          {visibleItems.map((item) => {
            const Icon = item.icon;
            const isActive = activePath === item.path;

            return (
              <Link
                key={item.path}
                to={item.path}
                aria-current={isActive ? 'page' : undefined}
                className={[
                  'group inline-flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-sm transition-colors duration-150',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300 focus-visible:ring-offset-1',
                  isActive
                    ? 'bg-red-50 font-semibold text-red-800 shadow-sm ring-1 ring-red-100 hover:bg-red-50 hover:text-red-800'
                    : 'font-medium text-gray-600 hover:bg-gray-50 hover:text-gray-900',
                ].join(' ')}
              >
                <Icon
                  className={[
                    'h-4 w-4 shrink-0 transition-colors duration-150',
                    isActive
                      ? 'text-red-600'
                      : 'text-gray-500 group-hover:text-gray-700',
                  ].join(' ')}
                  aria-hidden
                />
                <span className="whitespace-nowrap">{item.label}</span>
              </Link>
            );
          })}
        </nav>
      </div>
    </div>
  );
};

export default MaintenanceNavbar;
