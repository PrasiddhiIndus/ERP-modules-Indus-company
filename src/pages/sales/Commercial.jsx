import React, { useState, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { BillingProvider, useBilling } from '../../contexts/BillingContext';
import { COMMERCIAL_MODULE_MANPOWER_TRAINING } from '../../constants/commercialModuleType';
import CommercialMtDashboard from '../manpowerProject/CommercialMtDashboard';
import POEntry from './POEntry';
import ContactLog from './ContactLog';
import PoWoSignoffAssignmentTab from './poWorkflow/PoWoSignoffAssignmentTab';

const TAB_IDS = ['po-entry', 'contact-log', 'signoff-assignment'];
/** URL segment per tab. Sign-off Assignment lives under Contract Management (same access rule). */
const TAB_PATHS = { 'signoff-assignment': 'po-entry/signoff-assignment' };
const tabFromPath = (rest) => (rest === TAB_PATHS['signoff-assignment'] ? 'signoff-assignment' : rest);

/** Commercial PO + Contact sub-routes for Manpower / Training commercial line. */
const COMMERCIAL_MT_BASE = '/app/commercial/manpower-training';

const CommercialInner = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const { billingError, clearBillingError } = useBilling();
  const pathRest = location.pathname.startsWith(COMMERCIAL_MT_BASE)
    ? location.pathname.slice(COMMERCIAL_MT_BASE.length).replace(/^\//, '') || 'po-entry'
    : 'po-entry';
  const isDashboardRoute = pathRest === 'dashboard';
  const [activeTab, setActiveTab] = useState(TAB_IDS.includes(tabFromPath(pathRest)) ? tabFromPath(pathRest) : 'po-entry');

  useEffect(() => {
    const rest = location.pathname.startsWith(COMMERCIAL_MT_BASE)
      ? location.pathname.slice(COMMERCIAL_MT_BASE.length).replace(/^\//, '') || 'po-entry'
      : 'po-entry';
    if (TAB_IDS.includes(tabFromPath(rest))) setActiveTab(tabFromPath(rest));
  }, [location.pathname]);

  const tabs = [
    { id: 'po-entry', label: 'Contract Management', component: POEntry },
    { id: 'contact-log', label: 'Contact Log', component: ContactLog },
    { id: 'signoff-assignment', label: 'Sign-off Assignment', component: PoWoSignoffAssignmentTab },
  ];

  const ActiveComponent = isDashboardRoute
    ? CommercialMtDashboard
    : tabs.find((t) => t.id === activeTab)?.component || POEntry;

  const handleTabChange = (tabId) => {
    setActiveTab(tabId);
    navigate(`${COMMERCIAL_MT_BASE}/${TAB_PATHS[tabId] || tabId}`);
  };

  return (
    <div className="min-h-screen bg-gray-50">
      {billingError && (
        <div className="bg-amber-50 border-b border-amber-200 px-4 py-2 flex items-center justify-between gap-2">
          <p className="text-sm text-amber-800">{billingError}</p>
          <button type="button" onClick={clearBillingError} className="text-amber-700 hover:text-amber-900 font-medium">Dismiss</button>
        </div>
      )}
      <div className="bg-white shadow-sm border-b border-gray-200">
        <div className="px-6 py-4">
          <h1 className="text-2xl font-bold text-gray-900">Commercial — Manpower / Training</h1>
          {!isDashboardRoute ? (
            <p className="text-gray-600 mt-1">PO/WO Management – Contract details (master source for Billing)</p>
          ) : null}
        </div>
        {!isDashboardRoute && (
          <div className="px-6 flex gap-2 border-t border-gray-100">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => handleTabChange(t.id)}
                className={`px-4 py-3 text-sm font-medium border-b-2 transition-colors ${
                  activeTab === t.id
                    ? 'border-purple-600 text-purple-700'
                    : 'border-transparent text-gray-500 hover:text-gray-700'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="flex-1">
        <ActiveComponent onNavigateTab={handleTabChange} />
      </div>
    </div>
  );
};

const Commercial = () => (
  <BillingProvider commercialModuleScope={COMMERCIAL_MODULE_MANPOWER_TRAINING}>
    <CommercialInner />
  </BillingProvider>
);

export default Commercial;
