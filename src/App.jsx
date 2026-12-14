import { useState, useEffect, Suspense } from "react";
import { BrowserRouter as Router, Routes, Route, Navigate, useParams, useLocation } from "react-router-dom";
import { AuthProvider } from "./contexts/AuthContext";
import { ThemeProvider } from "./contexts/ThemeContext";
import ProtectedRoute from "./components/ProtectedRoute";
import PageLoader from "./components/PageLoader";
import RouteErrorBoundary from "./components/RouteErrorBoundary";
import AppToaster from "./components/AppToaster";
import AppDialogHost from "./components/AppDialogHost";
import { AuditConsoleProvider } from "./contexts/AuditConsoleContext";
import { AppAccessConfigProvider } from "./contexts/AppAccessConfigContext";
import SalaryAdminGuard from "./pages/adminOperations/salaryAdmin/SalaryAdminGuard";
import RulesConsoleGuard from "./pages/adminOperations/rulesConsole/RulesConsoleGuard";
import ProbationReviewsGuard from "./pages/adminOperations/probationReviews/ProbationReviewsGuard";
import ActivityLogGuard from "./pages/adminOperations/ActivityLogGuard";
import ComplianceGuard from "./pages/compliance/payroll/ComplianceGuard";
import { checkSupabaseConnection } from "./lib/supabase";
import { runBackendDiagnostics } from "./lib/backendDiagnostics";
import {
  Layout,
  demoTenders,
  demoQuotations,
  Login,
  Register,
  ForgotPassword,
  ResetPassword,
  Dashboard,
  FireTender,
  FireTenderDashboard,
  FireTenderCostingHub,
  CostingList,
  CostingSheet,
  QuotationList,
  QuotationDetail,
  MainComponentPage,
  ManualSubCategoryPage,
  FireTenderMailTemplatePage,
  PriceMasterPage,
  AccessoriesPage,
  FinalComponentsPage,
  VehicleTypePage,
  OcSignoffAssignmentPage,
  ManpowerManagement,
  InternalQuotationList,
  InternalQuotationForm,
  ManpowerQuotationList,
  ManpowerConfiguration,
  Billing,
  Commercial,
  CommercialRmMmAmcIev,
  CommercialRmManpowerManagement,
  CommercialRmInternalQuotation,
  FireTenderVehicleManagement,
  StoreInventory,
  HrDashboard,
  HrCallingMaster,
  HrCallingMasterCandidates,
  HrCallingMasterReferral,
  HrCallingMasterOffers,
  HrCallingMasterOfferResponse,
  HrCallingMasterJoining,
  HrCallingMasterIom,
  HrCallingMasterConversion,
  HrCallingMasterDropdowns,
  HrCallingMasterEntry,
  AdminRecruitmentLayout,
  AdminRecruitmentDashboard,
  AdminRecruitmentRequisitions,
  AdminRecruitmentCandidates,
  AdminRecruitmentCandidate360,
  AdminRecruitmentInterviews,
  AdminRecruitmentOffers,
  AdminRecruitmentDocuments,
  AdminRecruitmentJoining,
  AdminRecruitmentConversion,
  AdminRecruitmentCommunication,
  AdminRecruitmentReports,
  AdminRecruitmentSettings,
  CandidatePortal,
  EmployeeDocumentPortal,
  HrSiteAttendance,
  HrSiteAttendanceDashboard,
  HrSiteAttendanceSites,
  HrSiteAttendancePeople,
  HrSiteAttendanceEntry,
  HrSiteAttendanceAdminView,
  HrSiteAttendanceSummary,
  Procurement,
  Operations,
  ProjectsBilling,
  ProjectsManagement,
  ProjectsDashboard,
  ProjectsTaskAllotment,
  ProjectsReports,
  ProjectsPoHub,
  ProjectsEnquiryHub,
  ProjectsQuotationHub,
  AccountsFinance,
  FinanceMasterPoAtGlance,
  FinancePlRedesign,
  PeopleManagement,
  PeoplePersonProfile,
  IfspEmployeeCompliance,
  GeneralCompliance,
  IfspEmployeeAttendance,
  IfspEmployeePayroll,
  IfspEmployeeLeaves,
  IfspEmployeeMaster,
  IfspEmployeeMasterDetail,
  GatePass,
  AdminOpsDashboard,
  AdminOpsAlerts,
  AdminOpsReports,
  ActivityLogHistoryPage,
  // AdminOpsSettings, // NAV_HIDDEN
  IndusPayrollPage,
  EmployeeOnboardingPage,
  EmployeeFnfPage,
  EmployeePoliciesPage,
  EmployeeAttendanceInputsPage,
  // EmployeeAttendanceSheetsPage,
  EmployeeLeavesPage,
  AllEmployeesDirectoryPage,
  EmployeeTourApprovalsPage,
  // EmployeeCompliancePage,
  // EmployeeSalaryInputsPage,
  EmployeeAttendanceDailyPage,
  EmployeeLeaveManagementPage,
  InactiveEmployeesPage,
  OfficialLettersPage,
  SurveysListPage,
  SurveyEditorPage,
  SurveyResponsesPage,
  NationalPublicHolidaysPage,
  // NAV_HIDDEN store pages
  // StoreItemMasterPage,
  // StoreMasterPage,
  // StoreSiteStockPage,
  // StoreIssuePage,
  // StoreReturnPage,
  // StoreTransferPage,
  // StorePlannerPage,
  // StoreReconciliationPage,
  // NAV_HIDDEN gate pages
  // GateEmployeeMovementPage,
  // GateGoodsPage,
  // GateVisitorsPage,
  // GateVehiclesPage,
  // GateDeliveryPage,
  // GateSecurityConsolePage,
  SalaryDashboardPage,
  SalaryAdminLayoutPage,
  RulesConsolePage,
  // SalaryMasterPage, // NAV_HIDDEN — CTC lives on Employee Master
  // SalaryEmployeeCtcPage,
  SalaryProcessingPage,
  SalaryProcessReportPage,
  PayrollMisRoutePage,
  ProbationReviewsPage,
  PettyCashLayoutPage,
  PettyCashDashboardPage,
  OverheadExpenseMasterPage,
  DailyExpenseEntryPage,
  ConferenceRoomsLayoutPage,
  ConferenceRoomsDashboardPage,
  ConferenceRoomsBookPage,
  ConferenceRoomsMyBookingsPage,
  ConferenceRoomsAdminPage,
  ProbationReviewDetailPage,
  SalaryComponentsMasterPage,
  CtcCalculatorPage,
  PayrollRuleMasterPage,
  CompliancePayrollLayoutPage,
  ComplianceDashboardPage,
  ComplianceFormsPage,
  WageStatutoryFormPage,
  CompliancePayrollProcessPage,
  // NAV_HIDDEN misc admin pages
  // MiscEventsPage,
  // MiscTravelPage,
  // MiscTasksPage,
  FireTenderManufacturing,
  AMC,
  Settings,
  CrmOutreach,
  UserManagement,
  SoftwareSubscriptions,
  ApiHealthDashboard,
  ItSupportLayout,
  ItSupportSupportTypeRoute,
  ItSupportDashboardPage,
  ItSupportRaiseTicketPage,
  ItSupportMyTicketsPage,
  ItSupportTicketQueuePage,
  ItSupportTicketDetailPage,
  ItSupportMastersPage,
  ItSupportReportsPage,
  QaLayout,
  QaDashboardPage,
  QaRequestsBoardPage,
  QaRequestDetailPage,
  QaTestCasesPage,
  QaTestCaseDetailPage,
  QaTestCaseFormPage,
  QaExecutionPage,
  QaDefectsPage,
  QaDefectDetailPage,
  QaTraceabilityPage,
  QaReleaseGatePage,
  QaAuditTrailPage,
  QaStandardsPage,
  QaManualPage,
  IndusLmsTrainings,
  LmsLayout,
  LmsAdminCoursesPage,
  LmsAdminCourseDetailPage,
  LmsAdminTemplatesPage,
  LmsMyLearningPage,
  LmsCoursePlayerPage,
  LmsExamTakePage,
  LmsCertificateVerifyPage,
  MarketingDashboard,
  LeadDashboard,
  LeadMaster,
  EnquiryMaster,
  QuotationTracker,
  CostingSheetList,
  CostingSheetDetail,
  MarketingInternalQuotationList,
  MarketingInternalQuotationForm,
  QuotationTemplatePage,
  FollowUpPlanner,
  ClientMaster,
  ProductCatalog,
  PurchaseOrders,
  MarketingPoAtGlance,
  MarketingSignatureConfig,
  ExpoSeminar,
  GSTUpload,
  MarketingReports,
  MaintenanceDashboard,
  MaintenanceEnquiryMaster,
  MaintenanceQuotationTracker,
  MaintenanceCostingSheetList,
  MaintenanceCostingSheetDetail,
  MaintenanceInternalQuotationList,
  MaintenanceInternalQuotationForm,
  MaintenanceQuotationTemplatePage,
  MaintenanceFollowUpPlanner,
  MaintenanceClientMaster,
  MaintenanceProductCatalog,
  MaintenancePurchaseOrders,
  MaintenanceMmPoEntry,
  MaintenancePoAtGlance,
  MaintenanceSignatureConfig,
  ProjectsPoAtGlance,
  ProjectsSignatureConfig,
  RmPoAtGlance,
  RmSignatureConfig,
  CommercialFireTenderManagement,
  MaintenanceExpoSeminar,
  MaintenanceGSTUpload,
  MaintenanceReports,
} from "./routes/lazyPages";
import IevConfigGuard from "./pages/projects/configurationTender/IevConfigGuard";

import {
  enforceDateInputAttributes,
  finalizeDateInputValue,
  isCompleteIsoDate,
} from "./utils/dateInput";

function ConnectionGuard({ children }) {
  useEffect(() => {
    let cancelled = false;
    checkSupabaseConnection().then(({ ok, message }) => {
      if (cancelled || ok) return;
      console.warn('Supabase health check failed:', message);
    });
    return () => { cancelled = true; };
  }, []);

  return children;
}

/** Legacy salary-master/:id URLs → Employee Master CTC tab */
function SalaryMasterCtcRedirect() {
  const { employeeId } = useParams();
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  params.set("tab", "ctc");
  return <Navigate to={`/app/admin/employee/master/${employeeId}?${params.toString()}`} replace />;
}

function App() {
  useEffect(() => {
    const applyRulesToAllDateInputs = () => {
      document.querySelectorAll('input[type="date"]').forEach((input) => {
        enforceDateInputAttributes(input);
      });
    };

    // Blur only: reject finished dates outside range. Never validate while typing segments.
    const handleDateInputBlur = (event) => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || input.type !== "date") return;
      enforceDateInputAttributes(input);

      const value = String(input.value || "");
      if (!value || !isCompleteIsoDate(value)) return;

      const finalized = finalizeDateInputValue(value);
      if (finalized !== value) {
        input.value = finalized;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }
    };

    const lastDateValue = new WeakMap();

    const handleDateInputWhileTyping = (event) => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || input.type !== "date") return;
      enforceDateInputAttributes(input);

      const value = String(input.value || "");
      if (value) {
        lastDateValue.set(input, value);
        return;
      }

      if (document.activeElement !== input) return;
      const previous = lastDateValue.get(input);
      if (!previous) return;

      queueMicrotask(() => {
        if (document.activeElement !== input || input.value) return;
        input.value = previous;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
    };

    applyRulesToAllDateInputs();
    let debounceId = null;
    const scheduleApplyRules = () => {
      if (debounceId != null) window.clearTimeout(debounceId);
      debounceId = window.setTimeout(() => {
        debounceId = null;
        applyRulesToAllDateInputs();
      }, 220);
    };
    const observer = new MutationObserver(scheduleApplyRules);
    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener("input", handleDateInputWhileTyping, true);
    document.addEventListener("change", handleDateInputWhileTyping, true);
    document.addEventListener("blur", handleDateInputBlur, true);

    return () => {
      if (debounceId != null) window.clearTimeout(debounceId);
      observer.disconnect();
      document.removeEventListener("input", handleDateInputWhileTyping, true);
      document.removeEventListener("change", handleDateInputWhileTyping, true);
      document.removeEventListener("blur", handleDateInputBlur, true);
    };
  }, []);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    // Dev-only: allow quickly testing network/schema/RLS from console.
    // Usage:
    // - In console: await window.runBackendDiagnostics()
    // - Or add `?diag=1` to the URL to auto-run once.
    window.runBackendDiagnostics = runBackendDiagnostics;
    const params = new URLSearchParams(window.location.search);
    if (params.get("diag") === "1") {
      runBackendDiagnostics()
        .then((rows) => {
          // eslint-disable-next-line no-console
          console.table(rows);
          return rows;
        })
        .catch((e) => {
          // eslint-disable-next-line no-console
          console.error("Backend diagnostics failed:", e);
        });
    }
  }, []);

  return (
    <ConnectionGuard>
    <ThemeProvider>
    <AuthProvider>
      <AppAccessConfigProvider>
        <AuditConsoleProvider>
          <Router
            future={{
              v7_startTransition: true,
              v7_relativeSplatPath: true,
            }}
          >
            <RouteErrorBoundary>
              <AppToaster />
              <AppDialogHost />
              <Suspense fallback={<PageLoader fullScreen />}>
                <Routes>
          {/* Public */}
          <Route path="/" element={<Login />} />
          {!import.meta.env.PROD && <Route path="/register" element={<Register />} />}
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/candidate-portal/:token" element={<CandidatePortal />} />
          {/* Opaque sealed offer/appointment link used in emails (hides /candidate-portal path). */}
          <Route path="/r/:token" element={<CandidatePortal />} />
          {/* Employee Master document upload (also accepted via /r/:token — same public path as recruitment). */}
          <Route path="/e/:token" element={<EmployeeDocumentPortal />} />
          <Route path="/employee-docs/:token" element={<EmployeeDocumentPortal />} />
          <Route path="/verify-certificate/:number" element={<LmsCertificateVerifyPage />} />

          {/* Protected with Layout */}
          <Route
            path="/app"
            element={
              <ProtectedRoute>
                <Layout />
              </ProtectedRoute>
            }
          >
            <Route index element={<Navigate to="/app/dashboard" replace />} />
            <Route path="dashboard" element={<Dashboard />} />
            <Route path="fire-tender" element={<FireTenderDashboard />} />
            <Route path="fire-tender/costing-hub" element={<Navigate to="/app/fire-tender/costing-hub/tender" replace />} />
            <Route path="fire-tender/costing-hub/:tab" element={<FireTenderCostingHub />} />
            <Route path="fire-tender/new" element={<Navigate to="/app/fire-tender/costing-hub/tender" replace />} />
            <Route path="fire-tender/list" element={<Navigate to="/app/fire-tender/costing-hub/tender" replace />} />
            <Route path="fire-tender/costing" element={<Navigate to="/app/fire-tender/costing-hub/costing" replace />} />
            <Route path="fire-tender/costing/:id" element={<CostingSheet tenders={demoTenders} />} />
            <Route path="fire-tender/quotation" element={<Navigate to="/app/fire-tender/costing-hub/quotation" replace />} />
            <Route path="fire-tender/:id" element={<FireTender />} />
            <Route path="fire-tender/quotation/:id" element={<QuotationDetail quotations={demoQuotations} />} />
            <Route path="fire-tender/configuration/main-component" element={<IevConfigGuard slug="main-component"><MainComponentPage /></IevConfigGuard>} />
            <Route path="fire-tender/configuration/manual-sub-category" element={<IevConfigGuard slug="manual-sub-category"><ManualSubCategoryPage /></IevConfigGuard>} />
            <Route path="fire-tender/configuration/fire-tender-mail-template" element={<IevConfigGuard slug="fire-tender-mail-template"><FireTenderMailTemplatePage /></IevConfigGuard>} />
            <Route path="fire-tender/configuration/price-master" element={<IevConfigGuard slug="price-master"><PriceMasterPage /></IevConfigGuard>} />
            <Route path="fire-tender/configuration/accessories" element={<IevConfigGuard slug="accessories"><AccessoriesPage /></IevConfigGuard>} />
            <Route path="fire-tender/configuration/final-components" element={<IevConfigGuard slug="final-components"><FinalComponentsPage /></IevConfigGuard>} />
            <Route path="fire-tender/configuration/vehicle-type" element={<IevConfigGuard slug="vehicle-type"><VehicleTypePage /></IevConfigGuard>} />
            <Route path="fire-tender/configuration/oc-sign-off" element={<IevConfigGuard slug="oc-sign-off"><OcSignoffAssignmentPage /></IevConfigGuard>} />

            <Route path="manpower" element={<ManpowerManagement />} />
            <Route path="manpower/list" element={<Navigate to="/app/manpower" replace />} />
            {/* Flow: Enquiry -> Internal Quotation -> Quotation */}
            <Route path="manpower/internal-quotation" element={<InternalQuotationList />} />
            <Route path="manpower/internal-quotation/:id" element={<InternalQuotationForm />} />
            <Route path="manpower/quotation" element={<ManpowerQuotationList />} />

            {/* Manpower configuration */}
            <Route path="manpower/configuration" element={<Navigate to="/app/manpower/configuration/roles" replace />} />
            <Route path="manpower/configuration/:section" element={<ManpowerConfiguration />} />
            <Route path="manpower/:id" element={<ManpowerManagement />} />

            <Route path="commercial/manpower-training/manpower-management/dashboard" element={<ManpowerManagement />} />
            <Route path="commercial/manpower-training/manpower-management" element={<ManpowerManagement />} />
            <Route path="commercial/manpower-training/manpower-management/:id" element={<ManpowerManagement />} />
            <Route path="commercial/manpower-training/internal-quotation" element={<InternalQuotationList />} />
            <Route path="commercial/manpower-training/internal-quotation/:id" element={<InternalQuotationForm />} />

            {/* Reorganized Module Routes */}
            
            {/* HR & Admin */}
            <Route path="hr/dashboard" element={<HrDashboard />} />
            <Route path="hr/calling-master" element={<HrCallingMaster />}>
              <Route index element={<HrCallingMasterEntry />} />
              <Route path="candidates" element={<HrCallingMasterCandidates />} />
              <Route path="referral" element={<HrCallingMasterReferral />} />
              <Route path="offer-generation" element={<HrCallingMasterOffers />} />
              <Route path="offer-response" element={<HrCallingMasterOfferResponse />} />
              <Route path="joining" element={<HrCallingMasterJoining />} />
              <Route path="iom" element={<HrCallingMasterIom />} />
              <Route path="conversion" element={<HrCallingMasterConversion />} />
              <Route path="dropdown-master" element={<HrCallingMasterDropdowns />} />
              <Route path="database" element={<Navigate to="/app/hr/calling-master" replace />} />
            </Route>
            <Route path="hr" element={<Navigate to="/app/hr/site-attendance" replace />} />
            <Route path="hr/employee-master" element={<Navigate to="/app/hr/site-attendance" replace />} />
            <Route path="hr/salary-inputs" element={<Navigate to="/app/hr/site-attendance" replace />} />
            <Route path="attendance" element={<Navigate to="/app/hr/site-attendance" replace />} />
            <Route path="salary" element={<Navigate to="/app/hr/payroll/salary/dashboard" replace />} />
            <Route path="payroll" element={<Navigate to="/app/hr/payroll/salary/dashboard" replace />} />
            <Route path="hr/payroll" element={<Navigate to="/app/hr/payroll/salary/dashboard" replace />} />
            <Route path="hr/payroll/dashboard" element={<Navigate to="/app/hr/payroll/salary/dashboard" replace />} />
            <Route path="hr/payroll/entry" element={<Navigate to="/app/hr/payroll/salary/dashboard" replace />} />
            <Route path="hr/payroll/year" element={<Navigate to="/app/hr/payroll/salary/dashboard" replace />} />
            <Route path="hr/payroll/formula" element={<Navigate to="/app/hr/payroll/salary/dashboard" replace />} />
            <Route path="hr/payroll/salary" element={<Navigate to="/app/hr/payroll/salary/dashboard" replace />} />
            <Route path="hr/payroll/salary/*" element={<IndusPayrollPage />} />
            <Route path="hr/site-attendance" element={<HrSiteAttendance />}>
              <Route index element={<Navigate to="dashboard" replace />} />
              <Route path="dashboard" element={<HrSiteAttendanceDashboard />} />
              <Route path="sites" element={<HrSiteAttendanceSites />} />
              <Route path="people" element={<HrSiteAttendancePeople />} />
              <Route path="attendance" element={<HrSiteAttendanceEntry />} />
              <Route path="admin-view" element={<HrSiteAttendanceAdminView />} />
              <Route path="summary" element={<HrSiteAttendanceSummary />} />
              <Route path="hr-managers" element={<Navigate to="sites" replace />} />
            </Route>
            <Route path="people-management" element={<PeopleManagement />} />
            <Route path="people-management/:personId" element={<PeoplePersonProfile />} />
            
            {/* Compliance — Vivek, Vaisakh / Vaishak, and Rahul only */}
            <Route
              path="ifsp-employee-compliance"
              element={
                <ComplianceGuard>
                  <IfspEmployeeCompliance />
                </ComplianceGuard>
              }
            />
            <Route
              path="general-compliance"
              element={
                <ComplianceGuard>
                  <GeneralCompliance />
                </ComplianceGuard>
              }
            />
            <Route
              path="compliance"
              element={
                <ComplianceGuard>
                  <CompliancePayrollLayoutPage />
                </ComplianceGuard>
              }
            >
              <Route index element={<Navigate to="dashboard" replace />} />
              <Route path="dashboard" element={<ComplianceDashboardPage />} />
              <Route path="forms" element={<ComplianceFormsPage />} />
              <Route path="forms/:formKey" element={<WageStatutoryFormPage />} />
              <Route path="payroll-process" element={<CompliancePayrollProcessPage />} />
            </Route>
            <Route path="admin/compliance/*" element={<Navigate to="/app/compliance/dashboard" replace />} />
            
            {/* Admin */}
            <Route path="ifsp-employee-master" element={<IfspEmployeeMaster />} />
            <Route path="ifsp-employee-attendance" element={<IfspEmployeeAttendance />} />
            <Route path="ifsp-employee-payroll" element={<IfspEmployeePayroll />} />
            <Route path="ifsp-employee-leaves" element={<IfspEmployeeLeaves />} />
            <Route path="store-inventory" element={<StoreInventory />} />
            <Route path="gate-pass" element={<GatePass />} />

            {/* Unified Admin module routes */}
            <Route path="admin" element={<Navigate to="/app/admin/dashboard" replace />} />
            <Route path="admin/dashboard" element={<AdminOpsDashboard />} />
            <Route path="admin/recruitment" element={<AdminRecruitmentLayout />}>
              <Route index element={<AdminRecruitmentDashboard />} />
              <Route path="requisitions" element={<AdminRecruitmentRequisitions />} />
              <Route path="candidates" element={<AdminRecruitmentCandidates />} />
              <Route path="candidates/:candidateId" element={<AdminRecruitmentCandidate360 />} />
              <Route path="interviews" element={<AdminRecruitmentInterviews />} />
              <Route path="offers" element={<AdminRecruitmentOffers />} />
              <Route path="documents" element={<AdminRecruitmentDocuments />} />
              <Route path="joining" element={<AdminRecruitmentJoining />} />
              <Route path="conversion" element={<AdminRecruitmentConversion />} />
              <Route path="communication" element={<AdminRecruitmentCommunication />} />
              <Route path="reports" element={<AdminRecruitmentReports />} />
              <Route path="settings" element={<AdminRecruitmentSettings />} />
              <Route path="referral" element={<Navigate to="/app/admin/recruitment/candidates" replace />} />
              <Route path="offer-generation" element={<Navigate to="/app/admin/recruitment/offers" replace />} />
              <Route path="offer-response" element={<Navigate to="/app/admin/recruitment/offers" replace />} />
              <Route path="iom" element={<Navigate to="/app/admin/recruitment/joining" replace />} />
              <Route path="dropdown-master" element={<Navigate to="/app/admin/recruitment/settings" replace />} />
            </Route>
            <Route path="admin/recruitment/classic/*" element={<Navigate to="/app/admin/recruitment" replace />} />
            <Route path="admin/payroll/*" element={<Navigate to="/app/admin/dashboard" replace />} />
            <Route path="admin/employee/master" element={<IfspEmployeeMaster />} />
            <Route path="admin/employee/master/:employeeId" element={<IfspEmployeeMasterDetail />} />
            <Route path="admin/employee/all" element={<Navigate to="/app/all-employees" replace />} />
            {/* NAV_HIDDEN (Aug 2026): hidden admin modules redirect to dashboard */}
            <Route path="admin/employee/onboarding" element={<EmployeeOnboardingPage />} />
            <Route path="admin/employee/attendance-inputs" element={<EmployeeAttendanceInputsPage />} />
            <Route path="admin/employee/attendance-daily" element={<EmployeeAttendanceDailyPage />} />
            <Route path="admin/employee/national-holidays" element={<NationalPublicHolidaysPage />} />
            <Route path="admin/employee/leave-management" element={<EmployeeLeaveManagementPage />} />
            <Route path="admin/employee/attendance-sheets" element={<Navigate to="/app/admin/dashboard" replace />} />
            <Route path="admin/employee/leaves-permissions" element={<EmployeeLeavesPage />} />
            <Route path="admin/employee/tour-approvals" element={<EmployeeTourApprovalsPage />} />
            <Route path="admin/employee/compliance-documents" element={<Navigate to="/app/admin/dashboard" replace />} />
            <Route path="admin/employee/salary-inputs" element={<Navigate to="/app/admin/dashboard" replace />} />
            <Route path="admin/employee/exit-ff" element={<EmployeeFnfPage />} />
            <Route path="admin/employee/policies" element={<EmployeePoliciesPage />} />
            <Route path="admin/employee/official-letters" element={<OfficialLettersPage />} />
            <Route path="admin/employee/surveys" element={<SurveysListPage />} />
            <Route path="admin/employee/surveys/new" element={<SurveyEditorPage />} />
            <Route path="admin/employee/surveys/:surveyId" element={<SurveyResponsesPage />} />
            <Route path="admin/employee/surveys/:surveyId/edit" element={<SurveyEditorPage />} />
            <Route path="admin/surveys" element={<Navigate to="/app/admin/employee/surveys" replace />} />
            <Route path="admin/employee/inactive" element={<InactiveEmployeesPage />} />
            <Route path="admin/store/*" element={<Navigate to="/app/admin/dashboard" replace />} />
            <Route path="admin/gate/*" element={<Navigate to="/app/admin/dashboard" replace />} />
            <Route
              path="admin/salary-admin"
              element={
                <SalaryAdminGuard>
                  <SalaryAdminLayoutPage />
                </SalaryAdminGuard>
              }
            >
              <Route index element={<Navigate to="dashboard" replace />} />
              <Route path="dashboard" element={<SalaryDashboardPage />} />
              <Route path="salary-components" element={<SalaryComponentsMasterPage />} />
              <Route path="payroll-rules" element={<PayrollRuleMasterPage />} />
              <Route path="ctc-calculator" element={<CtcCalculatorPage />} />
              <Route path="salary-processing" element={<SalaryProcessingPage />} />
              <Route path="reports" element={<SalaryProcessReportPage />} />
              <Route path="mis" element={<PayrollMisRoutePage />} />
            </Route>
            <Route path="admin/payroll-mis" element={<PayrollMisRoutePage standalone />} />
            <Route
              path="admin/probation-reviews"
              element={<ProbationReviewsGuard><ProbationReviewsPage /></ProbationReviewsGuard>}
            />
            <Route
              path="admin/probation-reviews/:id"
              element={<ProbationReviewsGuard><ProbationReviewDetailPage /></ProbationReviewsGuard>}
            />
            <Route path="admin/salary-admin/salary-master" element={<Navigate to="/app/admin/salary-admin/dashboard" replace />} />
            <Route
              path="admin/salary-admin/salary-master/:employeeId"
              element={<SalaryAdminGuard><SalaryMasterCtcRedirect /></SalaryAdminGuard>}
            />
            <Route
              path="admin/rules-console"
              element={<RulesConsoleGuard><RulesConsolePage /></RulesConsoleGuard>}
            />
            <Route path="admin/petty-cash" element={<PettyCashLayoutPage />}>
              <Route index element={<Navigate to="dashboard" replace />} />
              <Route path="dashboard" element={<PettyCashDashboardPage />} />
              <Route path="daily-entry" element={<DailyExpenseEntryPage />} />
              <Route path="masters" element={<OverheadExpenseMasterPage />} />
              <Route path="*" element={<Navigate to="dashboard" replace />} />
            </Route>
            <Route path="conference-rooms" element={<ConferenceRoomsLayoutPage />}>
              <Route index element={<Navigate to="dashboard" replace />} />
              <Route path="dashboard" element={<ConferenceRoomsDashboardPage />} />
              <Route path="book" element={<ConferenceRoomsBookPage />} />
              <Route path="my-bookings" element={<ConferenceRoomsMyBookingsPage />} />
              <Route path="admin" element={<ConferenceRoomsAdminPage />} />
              <Route path="*" element={<Navigate to="dashboard" replace />} />
            </Route>
            {/* Legacy Admin path → Internal Utilities */}
            <Route
              path="admin/conference-rooms/*"
              element={<Navigate to="/app/conference-rooms/dashboard" replace />}
            />
            <Route path="admin/misc/*" element={<Navigate to="/app/admin/dashboard" replace />} />
            <Route path="admin/alerts-notifications" element={<AdminOpsAlerts />} />
            <Route path="admin/reports-analytics" element={<AdminOpsReports />} />
            <Route path="admin/activity-log" element={<Navigate to="/app/activity-history" replace />} />
            <Route path="admin/settings-masters" element={<Navigate to="/app/admin/dashboard" replace />} />

            {/* Legacy Admin Operations URL redirect */}
            <Route path="admin-operations/*" element={<Navigate to="/app/admin/dashboard" replace />} />
            
            {/* Sales */}
            {/* Manpower Enquiry already exists above */}
            
            {/* Commercial — Manpower / Training */}
            <Route path="commercial/manpower-training" element={<Commercial />} />
            <Route path="commercial/manpower-training/dashboard" element={<Commercial />} />
            <Route path="commercial/manpower-training/po-entry" element={<Commercial />} />
            <Route path="commercial/manpower-training/contact-log" element={<Commercial />} />
            <Route path="commercial/manpower-training/fire-tender-management" element={<CommercialFireTenderManagement />} />
            {/* Commercial PO At Glance was removed (PO/WO Management carries the approval workflow); old links land on Contract Management. */}
            <Route path="commercial/manpower-training/po-at-glance/*" element={<Navigate to="/app/commercial/manpower-training/po-entry" replace />} />
            <Route path="commercial/manpower-training/po-entry/signoff-assignment" element={<Commercial />} />

            {/* Commercial — R&M */}
            <Route path="commercial/rm-mm-amc-iev" element={<CommercialRmMmAmcIev />} />
            <Route path="commercial/rm-mm-amc-iev/dashboard" element={<CommercialRmMmAmcIev />} />
            <Route path="commercial/rm-mm-amc-iev/po-entry" element={<CommercialRmMmAmcIev />} />
            <Route path="commercial/rm-mm-amc-iev/contact-log" element={<CommercialRmMmAmcIev />} />
            <Route path="commercial/rm-mm-amc-iev/po-at-glance" element={<RmPoAtGlance />} />
            <Route path="commercial/rm-mm-amc-iev/po-at-glance/signature-config" element={<RmSignatureConfig />} />
            <Route path="commercial/rm-mm-amc-iev/fire-tender-management" element={<Navigate to="/app/commercial/manpower-training/fire-tender-management" replace />} />
            <Route path="commercial/rm-mm-amc-iev/manpower-management" element={<CommercialRmManpowerManagement />} />
            <Route path="commercial/rm-mm-amc-iev/manpower-management/:id" element={<CommercialRmManpowerManagement />} />
            <Route path="commercial/rm-mm-amc-iev/internal-quotation" element={<CommercialRmInternalQuotation />} />
            <Route path="commercial/rm-mm-amc-iev/internal-quotation/:id" element={<CommercialRmInternalQuotation />} />

            <Route path="commercial" element={<Navigate to="/app/commercial/manpower-training/po-entry" replace />} />
            <Route path="commercial/dashboard" element={<Navigate to="/app/commercial/manpower-training/dashboard" replace />} />
            <Route path="commercial/po-entry" element={<Navigate to="/app/commercial/manpower-training/po-entry" replace />} />
            <Route path="commercial/contact-log" element={<Navigate to="/app/commercial/manpower-training/contact-log" replace />} />

            {/* Billing (includes Reports and Tracking as sub-tabs) — single route keeps module mounted across tab URLs */}
            <Route path="billing/*" element={<Billing />} />

            {/* Redirect old top-level routes to Billing sub-routes */}
            <Route path="tracking" element={<Navigate to="/app/billing/tracking" replace />} />
            <Route path="tracking/pa-worklist" element={<Navigate to="/app/billing/tracking/pa-worklist" replace />} />
            <Route path="tracking/penalty-logs" element={<Navigate to="/app/billing/tracking/penalty-logs" replace />} />
            <Route path="reports" element={<Navigate to="/app/billing/reports" replace />} />
            <Route path="reports/outstanding" element={<Navigate to="/app/billing/reports" replace />} />
            <Route path="reports/deduction-analysis" element={<Navigate to="/app/billing/reports" replace />} />
            
            {/* Operations */}
            <Route path="operations" element={<Operations />} />
            <Route path="operations/expenses" element={<Operations />} />
            <Route path="operations/expenses/summary" element={<Operations />} />
            <Route path="operations/expenses/site-dashboard" element={<Operations />} />
            <Route path="operations/advances" element={<Operations />} />
            <Route path="operations/advances/approval" element={<Operations />} />
            <Route path="operations/advances/settlement" element={<Operations />} />
            <Route path="operations/advances/outstanding" element={<Operations />} />
            <Route path="operations/medical" element={<Operations />} />
            <Route path="operations/medical/due" element={<Operations />} />
            <Route path="operations/medical/centers" element={<Operations />} />
            <Route path="operations/medical/:id" element={<Operations />} />
            <Route path="operations/accommodation" element={<Operations />} />
            <Route path="operations/accommodation/rent-entry" element={<Operations />} />
            <Route path="operations/accommodation/dashboard" element={<Operations />} />
            <Route path="operations/accommodation/history" element={<Operations />} />
            <Route path="operations/accommodation/:id" element={<Operations />} />
            <Route path="operations/dahej-expenses" element={<Navigate to="/app/operations/dahej-expenses/register" replace />} />
            <Route path="operations/dahej-expenses/register" element={<Operations />} />
            <Route path="operations/dahej-expenses/dashboard" element={<Operations />} />
            <Route path="operations/dahej-expenses/monthly-register" element={<Operations />} />
            <Route path="operations/dahej-expenses/vehicle-master" element={<Operations />} />
            <Route path="operations/dahej-expenses/booking-locations" element={<Operations />} />
            <Route path="operations/dahej-expenses/reports" element={<Operations />} />
            <Route path="fire-tender-vehicle-management" element={<FireTenderVehicleManagement />} />
            
            {/* Projects */}
            <Route path="projects/dashboard" element={<ProjectsDashboard />} />
            {/* Task Allotment — shares projects.dashboard access */}
            <Route path="projects/dashboard/task-allotment" element={<ProjectsTaskAllotment />} />
            <Route path="projects/reports" element={<ProjectsReports />} />
            <Route path="projects-management" element={<ProjectsManagement />} />
            <Route path="projects-billing" element={<ProjectsBilling />} />
            <Route path="projects/po" element={<ProjectsPoHub />} />
            <Route path="projects/po/po-wo-sub-coordinator" element={<ProjectsPoHub />} />
            <Route path="projects/po/budget" element={<ProjectsPoHub />} />
            <Route path="projects/po/expense" element={<ProjectsPoHub />} />
            <Route path="projects/po/po-entry" element={<ProjectsPoHub />} />
            <Route path="projects/po/contact-log" element={<ProjectsPoHub />} />
            <Route path="projects/enquiry" element={<ProjectsEnquiryHub />} />
            <Route path="projects/enquiry/enquiry-dashboard" element={<ProjectsEnquiryHub />} />
            <Route path="projects/enquiry/enquiry-entry" element={<ProjectsEnquiryHub />} />
            <Route path="projects/enquiry/enquiry-database" element={<ProjectsEnquiryHub />} />
            <Route path="projects/enquiry/enquiry-kpi" element={<ProjectsEnquiryHub />} />
            <Route path="projects/enquiry/enquiry-dropdown" element={<ProjectsEnquiryHub />} />
            <Route path="projects/quotation" element={<ProjectsQuotationHub />} />
            <Route path="projects/quotation/quotation-dashboard" element={<ProjectsQuotationHub />} />
            <Route path="projects/quotation/quotation-entry" element={<ProjectsQuotationHub />} />
            <Route path="projects/quotation/quotation-summary" element={<ProjectsQuotationHub />} />
            <Route path="projects/quotation/quotation-list" element={<ProjectsQuotationHub />} />
            <Route path="projects/quotation/quotation-board" element={<ProjectsQuotationHub />} />
            <Route path="projects/quotation/quotation-dropdown" element={<ProjectsQuotationHub />} />
            <Route path="projects/quotation/quotation-templates" element={<ProjectsQuotationHub />} />
            
            {/* Procurement */}
            <Route path="procurement" element={<Procurement />} />
            
            {/* Fire Tender */}
            {/* Fire Tender Costing already exists above */}
            <Route path="fire-tender-manufacturing" element={<FireTenderManufacturing />} />
            
            {/* AMC Management */}
            <Route path="amc" element={<AMC />} />
            <Route path="amc/customers" element={<AMC />} />
            <Route path="amc/contracts" element={<AMC />} />
            <Route path="amc/sites" element={<AMC />} />
            <Route path="amc/assets" element={<AMC />} />
            <Route path="amc/pm-schedule" element={<AMC />} />
            <Route path="amc/complaints" element={<AMC />} />
            <Route path="amc/visits" element={<AMC />} />
            <Route path="amc/technicians" element={<AMC />} />
            <Route path="amc/service-reports" element={<AMC />} />
            <Route path="amc/alerts" element={<AMC />} />
            <Route path="amc/reports" element={<AMC />} />
            <Route path="amc/settings" element={<AMC />} />
            
            {/* Finance/Accounts */}
            <Route path="accounts-finance" element={<AccountsFinance />} />
            <Route path="accounts-finance/sites" element={<AccountsFinance />} />
            <Route path="accounts-finance/revenue-heads" element={<AccountsFinance />} />
            <Route path="accounts-finance/expense-heads" element={<AccountsFinance />} />
            <Route path="accounts-finance/budget-versions" element={<AccountsFinance />} />
            <Route path="accounts-finance/revenue" element={<AccountsFinance />} />
            <Route path="accounts-finance/expenses" element={<AccountsFinance />} />
            <Route path="accounts-finance/budget-vs-actual" element={<AccountsFinance />} />
            <Route path="accounts-finance/cost-allocation" element={<AccountsFinance />} />
            <Route path="accounts-finance/import-export" element={<AccountsFinance />} />
            <Route path="accounts-finance/reports" element={<AccountsFinance />} />
            <Route path="accounts-finance/reports/site-ledger" element={<AccountsFinance />} />
            <Route path="accounts-finance/bank-formats" element={<AccountsFinance />} />
            <Route path="accounts-finance/settings" element={<AccountsFinance />} />
            <Route path="accounts-finance/po-at-glance" element={<FinanceMasterPoAtGlance />} />
            {/* P&L redesign prototype — frontend only, mock data; same access as P&L (finance.pl prefix) */}
            <Route path="accounts-finance/pl-redesign" element={<FinancePlRedesign />} />

            {/* Indus LMS / Trainings */}
            <Route path="indus-lms-trainings" element={<IndusLmsTrainings />} />
            <Route path="indus-lms" element={<LmsLayout />}>
              <Route index element={<LmsAdminCoursesPage />} />
              <Route path="templates" element={<LmsAdminTemplatesPage />} />
              <Route path="courses/:courseId" element={<LmsAdminCourseDetailPage />} />
            </Route>
            <Route path="my-learning" element={<LmsMyLearningPage />} />
            <Route path="my-learning/:courseId" element={<LmsCoursePlayerPage />} />
            <Route path="my-learning/:courseId/exam/:attemptId" element={<LmsExamTakePage />} />

            {/* Marketing Module Routes */}
            <Route path="marketing" element={<MarketingDashboard />} />
            <Route path="marketing/lead-dashboard" element={<LeadDashboard />} />
            <Route path="marketing/lead-master" element={<LeadMaster />} />
            <Route path="marketing/enquiry-master" element={<EnquiryMaster />} />
            <Route path="marketing/quotation-tracker" element={<QuotationTracker />} />
            <Route path="marketing/quotation-tracker/costing" element={<CostingSheetList />} />
            <Route path="marketing/quotation-tracker/costing/:id" element={<CostingSheetDetail />} />
            <Route path="marketing/quotation-tracker/internal-quotation" element={<MarketingInternalQuotationList />} />
            <Route path="marketing/quotation-tracker/internal-quotation/:id" element={<MarketingInternalQuotationForm />} />
            <Route path="marketing/mail-templates" element={<QuotationTemplatePage />} />
            <Route path="marketing/follow-up-planner" element={<FollowUpPlanner />} />
            <Route path="marketing/client-master" element={<ClientMaster />} />
            <Route path="marketing/product-catalog" element={<ProductCatalog />} />
            <Route path="marketing/purchase-orders" element={<PurchaseOrders />} />
            <Route path="marketing/po-at-glance" element={<MarketingPoAtGlance />} />
            <Route path="marketing/po-at-glance/signature-config" element={<MarketingSignatureConfig />} />
            <Route path="marketing/expo-seminar" element={<ExpoSeminar />} />
            <Route path="marketing/gst-upload" element={<GSTUpload />} />
            <Route path="marketing/reports-analytics" element={<MarketingReports />} />

            {/* Maintenance Module Routes */}
            <Route path="maintenance" element={<MaintenanceDashboard />} />
            <Route path="maintenance/enquiry-master" element={<Navigate to="/app/maintenance/enquiry-master/enquiry-dashboard" replace />} />
            <Route path="maintenance/enquiry-master/:tab" element={<MaintenanceEnquiryMaster />} />
            <Route path="maintenance/enquiry-register" element={<Navigate to="/app/maintenance/enquiry-master/enquiry-dashboard" replace />} />
            <Route path="maintenance/enquiry-register/:tab" element={<Navigate to="/app/maintenance/enquiry-master/enquiry-dashboard" replace />} />
            <Route path="maintenance/quotation-tracker" element={<MaintenanceQuotationTracker />} />
            <Route path="maintenance/quotation-tracker/costing" element={<MaintenanceCostingSheetList />} />
            <Route path="maintenance/quotation-tracker/costing/:id" element={<MaintenanceCostingSheetDetail />} />
            <Route path="maintenance/quotation-tracker/internal-quotation" element={<MaintenanceInternalQuotationList />} />
            <Route path="maintenance/quotation-tracker/internal-quotation/:id" element={<MaintenanceInternalQuotationForm />} />
            <Route path="maintenance/mail-templates" element={<MaintenanceQuotationTemplatePage />} />
            <Route path="maintenance/follow-up-planner" element={<MaintenanceFollowUpPlanner />} />
            <Route path="maintenance/client-master" element={<MaintenanceClientMaster />} />
            <Route path="maintenance/product-catalog" element={<MaintenanceProductCatalog />} />
            <Route path="maintenance/purchase-orders" element={<MaintenancePurchaseOrders />} />
            <Route path="maintenance/mm-po-entry" element={<MaintenanceMmPoEntry />} />
            <Route path="maintenance/po-at-glance" element={<MaintenancePoAtGlance />} />
            <Route path="maintenance/po-at-glance/signature-config" element={<MaintenanceSignatureConfig />} />
            <Route path="projects-po-at-glance" element={<ProjectsPoAtGlance />} />
            <Route path="projects-po-at-glance/signature-config" element={<ProjectsSignatureConfig />} />
            <Route path="maintenance/expo-seminar" element={<MaintenanceExpoSeminar />} />
            <Route path="maintenance/gst-upload" element={<MaintenanceGSTUpload />} />
            <Route path="maintenance/reports-analytics" element={<MaintenanceReports />} />

            <Route path="crm-outreach" element={<CrmOutreach />} />

            {/* Super Admin-only modules */}
            <Route path="user-management" element={<UserManagement />} />
            <Route path="all-employees" element={<AllEmployeesDirectoryPage />} />
            <Route path="software-subscriptions-reminders" element={<SoftwareSubscriptions />} />
            <Route path="api-health" element={<ApiHealthDashboard />} />
            <Route path="it-support" element={<ItSupportLayout />}>
              <Route path="my" element={<ItSupportMyTicketsPage />} />
              <Route path="tickets/:id" element={<ItSupportTicketDetailPage />} />
              <Route path="reports" element={<ItSupportReportsPage />} />
              <Route path=":supportType" element={<ItSupportSupportTypeRoute />}>
                <Route index element={<ItSupportDashboardPage />} />
                <Route path="raise" element={<ItSupportRaiseTicketPage />} />
                <Route path="queue" element={<ItSupportTicketQueuePage />} />
                <Route path="masters" element={<ItSupportMastersPage />} />
              </Route>
            </Route>
            <Route path="qa" element={<QaLayout />}>
              <Route index element={<QaDashboardPage />} />
              <Route path="requests" element={<QaRequestsBoardPage />} />
              <Route path="requests/:idOrCode" element={<QaRequestDetailPage />} />
              <Route path="cases" element={<QaTestCasesPage />} />
              <Route path="cases/new" element={<QaTestCaseFormPage />} />
              <Route path="cases/:idOrCode/version" element={<QaTestCaseFormPage />} />
              <Route path="cases/:idOrCode/edit" element={<QaTestCaseFormPage />} />
              <Route path="cases/:idOrCode" element={<QaTestCaseDetailPage />} />
              <Route path="execution" element={<QaExecutionPage />} />
              <Route path="runs/:idOrCode" element={<QaExecutionPage />} />
              <Route path="defects" element={<QaDefectsPage />} />
              <Route path="defects/:idOrCode" element={<QaDefectDetailPage />} />
              <Route path="traceability" element={<QaTraceabilityPage />} />
              <Route path="release-gate" element={<QaReleaseGatePage />} />
              <Route path="audit" element={<QaAuditTrailPage />} />
              <Route path="standards" element={<QaStandardsPage />} />
              <Route path="manual" element={<QaManualPage />} />
            </Route>
            <Route
              path="activity-history"
              element={<ActivityLogGuard><ActivityLogHistoryPage /></ActivityLogGuard>}
            />

            {/* Settings */}
            <Route path="settings" element={<Settings />} />





          </Route>

          {/* Default redirect */}
          <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
              </Suspense>
            </RouteErrorBoundary>
          </Router>
        </AuditConsoleProvider>
      </AppAccessConfigProvider>
    </AuthProvider>
    </ThemeProvider>
    </ConnectionGuard>
  );
}

export default App;
