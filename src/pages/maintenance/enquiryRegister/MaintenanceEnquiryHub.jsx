import React, { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import './enquiryDashboard.css';
import EnquiryDashboard from './EnquiryDashboard';
import EnquiryDatabase from './EnquiryDatabase';
import EnquiryDropdown from './EnquiryDropdown';
import EnquiryKpi from './EnquiryKpi.jsx';
import { useAuth } from '../../../contexts/AuthContext';
import {
  getOpenableMaintenanceEnquiryTabs,
  isMaintenanceEnquiryViewOnly,
  MAINTENANCE_ENQUIRY_MASTER_PATH,
} from '../../../config/roles';

const TAB_IDS = ['enquiry-dashboard', 'enquiry-database', 'enquiry-kpi', 'enquiry-dropdown'];
const ENQUIRY_BASE = MAINTENANCE_ENQUIRY_MASTER_PATH;

function tabFromPath(pathname) {
  return pathname.startsWith(ENQUIRY_BASE)
    ? pathname.slice(ENQUIRY_BASE.length).replace(/^\//, '') || 'enquiry-dashboard'
    : 'enquiry-dashboard';
}

/** Maintenance — Enquiry Master: Dashboard, Enquiry Database, KPI and Enquiry Dropdown tabs. */
const MaintenanceEnquiryHub = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const { userProfile, accessibleModules, subModulePaths } = useAuth();
  const allowedTabs = getOpenableMaintenanceEnquiryTabs(userProfile, accessibleModules, subModulePaths);
  const pathRest = tabFromPath(location.pathname);
  const [activeTab, setActiveTab] = useState(TAB_IDS.includes(pathRest) ? pathRest : 'enquiry-dashboard');

  useEffect(() => {
    const rest = tabFromPath(location.pathname);
    if (TAB_IDS.includes(rest)) setActiveTab(rest);
  }, [location.pathname]);

  const tabs = [
    { id: 'enquiry-dashboard', label: 'Dashboard', component: EnquiryDashboard },
    { id: 'enquiry-database', label: 'Enquiry Database', component: EnquiryDatabase },
    { id: 'enquiry-kpi', label: 'KPI', component: EnquiryKpi },
    { id: 'enquiry-dropdown', label: 'Enquiry Dropdown', component: EnquiryDropdown },
  ].filter((t) => allowedTabs.includes(t.id));

  const tabAllowed = allowedTabs.includes(activeTab);

  useEffect(() => {
    if (!tabAllowed && allowedTabs.length) {
      navigate(`${ENQUIRY_BASE}/${allowedTabs[0]}`, { replace: true });
    }
  }, [tabAllowed, allowedTabs.join('|'), navigate]);

  const ActiveComponent = tabAllowed ? tabs.find((t) => t.id === activeTab)?.component : null;

  const handleTabChange = (tabId) => {
    setActiveTab(tabId);
    navigate(`${ENQUIRY_BASE}/${tabId}`);
  };

  return (
    <div className="min-h-screen bg-gray-50 maintenance-enquiry-hub">
      <div className="bg-white shadow-sm border-b border-gray-200">
        <div className="px-6 py-4">
          <h1 className="text-2xl font-bold text-gray-900">
            Maintenance — Enquiry Master
            {isMaintenanceEnquiryViewOnly(userProfile) ? (
              <span className="ml-2 align-middle rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600">
                View only
              </span>
            ) : null}
          </h1>
          <p className="text-gray-600 mt-1">
            Maintenance enquiry analytics, the enquiry master with Add Enquiry, and dropdown configuration.
          </p>
        </div>
        <div className="px-6 flex gap-2 border-t border-gray-100 overflow-x-auto">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => handleTabChange(t.id)}
              className={`px-4 py-3 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
                activeTab === t.id
                  ? 'border-red-600 text-red-700'
                  : 'border-transparent text-gray-500 hover:text-gray-700'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>
      <div className="flex-1">
        {ActiveComponent ? (
          <ActiveComponent />
        ) : !allowedTabs.length ? (
          <div className="p-6 text-sm text-gray-600">You do not have access to Maintenance Enquiry Master.</div>
        ) : null}
      </div>
    </div>
  );
};

export default MaintenanceEnquiryHub;
