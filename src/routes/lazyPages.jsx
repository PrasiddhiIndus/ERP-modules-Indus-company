import { lazyWithRetry as lazy } from "../lib/lazyWithRetry";

/** Load a module re-export as default (named export pages). */
function lazyNamed(importFn, exportName) {
  return lazy(() =>
    importFn().then((module) => ({
      default: module[exportName],
    }))
  );
}

// Demo / static data (small — keep eager)
export { default as demoTenders } from "../pages/projects/demoTenders";
export { default as demoQuotations } from "../pages/projects/demoQuotations";

// Shell — lazy so the public Login route does not download the entire ERP chrome
export const Layout = lazy(() => import("../contexts/Layout"));

// Public — Login is eager so its CSS is not a separate preload that can time out on slow prod
export { default as Login } from "../pages/Login";
export const Register = lazy(() => import("../pages/Register"));
export const ForgotPassword = lazy(() => import("../pages/ForgotPassword"));
export const ResetPassword = lazy(() => import("../pages/ResetPassword"));

// Core
export const Dashboard = lazy(() => import("../pages/Dashboard"));

// Projects — Fire tender
export const FireTender = lazy(() => import("../pages/projects/FireTender"));
export const FireTenderDashboard = lazy(() => import("../pages/projects/FireTenderDashboard"));
export const FireTenderCostingHub = lazy(() => import("../pages/projects/FireTenderCostingHub"));
export const CostingList = lazy(() => import("../pages/projects/CostingList"));
export const CostingSheet = lazy(() => import("../pages/projects/CostingSheet"));
export const QuotationList = lazy(() => import("../pages/projects/QuotationList"));
export const QuotationDetail = lazy(() => import("../pages/projects/QuotationDetail"));
export const MainComponentPage = lazy(() => import("../pages/projects/configurationTender/MainComponentPage"));
export const ManualSubCategoryPage = lazy(() => import("../pages/projects/configurationTender/ManualSubCategoryPage"));
export const FireTenderMailTemplatePage = lazy(() => import("../pages/projects/configurationTender/FireTenderMailTemplatePage"));
export const PriceMasterPage = lazy(() => import("../pages/projects/configurationTender/PriceMasterPage"));
export const AccessoriesPage = lazy(() => import("../pages/projects/configurationTender/AccessoriesPage"));
export const FinalComponentsPage = lazy(() => import("../pages/projects/configurationTender/FinalComponentsPage"));
export const VehicleTypePage = lazy(() => import("../pages/projects/configurationTender/VehicleTypePage"));
export const OcSignoffAssignmentPage = lazy(() => import("../pages/projects/configurationTender/OcSignoffAssignmentPage"));

// Manpower
export const ManpowerManagement = lazy(() => import("../pages/manpowerProject/ManpowerManagement"));
export const ManpowerEnquiryDashboard = lazy(() => import("../pages/manpowerProject/ManpowerEnquiryDashboard"));
export const InternalQuotationList = lazy(() => import("../pages/manpowerProject/enquiryProjects/InternalQuotationList"));
export const InternalQuotationForm = lazy(() => import("../pages/manpowerProject/enquiryProjects/InternalQuotationForm"));
export const ManpowerQuotationList = lazy(() => import("../pages/manpowerProject/quotation/ManpowerQuotationList"));
export const ManpowerConfiguration = lazy(() => import("../pages/manpowerProject/configuration/ManpowerConfiguration"));

// Business modules
export const Billing = lazy(() => import("../pages/billing/Billing"));
export const Commercial = lazy(() => import("../pages/sales/Commercial"));
export const CommercialRmMmAmcIev = lazy(() => import("../pages/commercial-rm-mm-amc-iev/CommercialRmMmAmcIev"));
export const CommercialRmManpowerManagement = lazy(() => import("../pages/commercial-rm-mm-amc-iev/ManpowerManagement"));
export const CommercialRmInternalQuotation = lazy(() => import("../pages/commercial-rm-mm-amc-iev/InternalQuotation"));
export const FireTenderVehicleManagement = lazy(() => import("../pages/fireTenderVehicle/FireTenderVehicleManagement"));
export const Attendance = lazy(() => import("../pages/attendance/Attendance"));
export const Salary = lazy(() => import("../pages/salary/Salary"));
export const StoreInventory = lazy(() => import("../pages/store/StoreInventory"));
export const HR = lazy(() => import("../pages/hr/HR"));
export const HrDashboard = lazy(() => import("../pages/hr/HrDashboard"));
export const HrEmployeeMaster = lazy(() => import("../pages/hr/HrEmployeeMaster"));
export const HrCallingMaster = lazy(() => import("../pages/hr/callingMaster/CallingMasterLayout"));
export const HrCallingMasterCandidates = lazy(() => import("../pages/hr/callingMaster/CallingMasterPage"));
export const HrCallingMasterReferral = lazy(() => import("../pages/hr/callingMaster/CallingMasterReferralPage"));
export const HrCallingMasterOffers = lazy(() => import("../pages/hr/callingMaster/CallingMasterOfferPage"));
export const HrCallingMasterOfferResponse = lazy(() => import("../pages/hr/callingMaster/CallingMasterOfferResponsePage"));
export const HrCallingMasterJoining = lazy(() => import("../pages/hr/callingMaster/CallingMasterJoiningPage"));
export const HrCallingMasterIom = lazy(() => import("../pages/hr/callingMaster/CallingMasterIomPage"));
export const HrCallingMasterConversion = lazy(() => import("../pages/hr/callingMaster/CallingMasterConversionPage"));
export const HrCallingMasterDropdowns = lazy(() => import("../pages/hr/callingMaster/CallingMasterDropdownPage"));
export const HrCallingMasterEntry = lazy(() => import("../pages/hr/callingMaster/CallingMasterEntry"));
export const AdminRecruitmentLayout = lazy(() => import("../pages/adminOperations/recruitment/RecruitmentLayout"));
export const AdminRecruitmentDashboard = lazy(() => import("../pages/adminOperations/recruitment/RecruitmentDashboard"));
export const AdminRecruitmentRequisitions = lazy(() => import("../pages/adminOperations/recruitment/RequisitionsPage"));
export const AdminRecruitmentCandidates = lazy(() => import("../pages/adminOperations/recruitment/CandidatesPage"));
export const AdminRecruitmentCandidate360 = lazy(() => import("../pages/adminOperations/recruitment/Candidate360Page"));
export const AdminRecruitmentInterviews = lazy(() => import("../pages/adminOperations/recruitment/InterviewsPage"));
export const AdminRecruitmentOffers = lazy(() => import("../pages/adminOperations/recruitment/OffersPage"));
export const AdminRecruitmentDocuments = lazy(() => import("../pages/adminOperations/recruitment/DocumentsPage"));
export const AdminRecruitmentJoining = lazy(() => import("../pages/adminOperations/recruitment/JoiningPage"));
export const AdminRecruitmentConversion = lazy(() => import("../pages/adminOperations/recruitment/ConversionPage"));
export const AdminRecruitmentCommunication = lazy(() => import("../pages/adminOperations/recruitment/CommunicationPage"));
export const AdminRecruitmentReports = lazy(() => import("../pages/adminOperations/recruitment/ReportsPage"));
export const AdminRecruitmentSettings = lazy(() => import("../pages/adminOperations/recruitment/SettingsPage"));
export const CandidatePortal = lazy(() => import("../pages/adminOperations/recruitment/CandidatePortalPage"));
export const EmployeeDocumentPortal = lazy(() => import("../pages/admin/employeeMaster/EmployeeDocumentPortalPage"));
export const HrSiteAttendance = lazy(() => import("../pages/hr/siteAttendance/SiteAttendanceLayout"));
export const HrSiteAttendanceDashboard = lazy(() => import("../pages/hr/siteAttendance/DashboardPage"));
export const HrSiteAttendanceSites = lazy(() => import("../pages/hr/siteAttendance/SiteMasterPage"));
export const HrSiteAttendancePeople = lazy(() => import("../pages/hr/siteAttendance/PeopleMasterPage"));
export const HrSiteAttendanceEntry = lazy(() => import("../pages/hr/siteAttendance/AttendanceEntryPage"));
export const HrSiteAttendanceAdminView = lazy(() => import("../pages/hr/siteAttendance/AdminAttendanceViewPage"));
export const HrSiteAttendanceSummary = lazy(() => import("../pages/hr/siteAttendance/SummaryPage"));
export const Procurement = lazy(() => import("../pages/procurement/Procurement"));
export const Operations = lazy(() => import("../pages/operations/Operations"));
export const ProjectsBilling = lazy(() => import("../pages/projectsBilling/ProjectsBilling"));
export const ProjectsManagement = lazy(() => import("../pages/projectsManagement/ProjectsManagement"));
export const ProjectsDashboard = lazy(() => import("../pages/projects/ProjectsDashboard"));
// Projects → Task Allotment (Supabase: projects.task_allotments + RPCs).
export const ProjectsTaskAllotment = lazy(() => import("../pages/projects/taskAllotment/TaskAllotmentApp"));
export const ProjectsReports = lazy(() => import("../pages/projects/ProjectsReports"));
export const ProjectsPoHub = lazy(() => import("../pages/projects/ProjectsPoHub"));
export const ProjectsEnquiryHub = lazy(() => import("../pages/projects/enquiry/ProjectsEnquiryHub"));
export const ProjectsQuotationHub = lazy(() => import("../pages/projects/quotation/ProjectsQuotationHub"));
export const AccountsFinance = lazy(() => import("../pages/finance/Finance"));
export const FinanceMasterPoAtGlance = lazy(() => import("../pages/finance/poAtGlance/MasterPoAtGlance"));
// Frontend-only P&L redesign prototype (mock data, no backend calls).
export const FinancePlRedesign = lazy(() => import("../pages/finance/pl-redesign/PlRedesignApp"));

// HR / admin / compliance
export const PeopleManagement = lazy(() => import("../pages/peopleManagement/PeopleManagement"));
export const PeoplePersonProfile = lazy(() => import("../pages/peopleManagement/PersonProfile"));
export const IfspEmployeeCompliance = lazy(() => import("../pages/compliance/IfspEmployeeCompliance"));
export const GeneralCompliance = lazy(() => import("../pages/compliance/GeneralCompliance"));
export const IfspEmployeeAttendance = lazy(() => import("../pages/admin/IfspEmployeeAttendance"));
export const IfspEmployeePayroll = lazy(() => import("../pages/admin/IfspEmployeePayroll"));
export const IfspEmployeeLeaves = lazy(() => import("../pages/admin/IfspEmployeeLeaves"));
export const IfspEmployeeMaster = lazy(() => import("../pages/admin/IfspEmployeeMaster"));
export const IfspEmployeeMasterDetail = lazy(() => import("../pages/admin/IfspEmployeeMasterDetail"));
export const GatePass = lazy(() => import("../pages/admin/GatePass"));

// Admin operations
export const AdminOpsDashboard = lazy(() => import("../pages/adminOperations/AdminOpsDashboard"));
export const AdminOpsAlerts = lazy(() => import("../pages/adminOperations/AdminOpsAlerts"));
export const AdminOpsReports = lazy(() => import("../pages/adminOperations/AdminOpsReports"));
export const AdminOpsSettings = lazy(() => import("../pages/adminOperations/AdminOpsSettings"));
export const ActivityLogHistoryPage = lazy(() => import("../pages/adminOperations/ActivityLogHistoryPage"));

export const IndusPayrollPage = lazy(() => import("../pages/hr/payroll/pages/PayrollPages"));
export const SalaryManagementLayout = lazy(() => import("../pages/hr/payroll/salary/SalaryLayout"));
export const SalaryManagementDashboard = lazyNamed(
  () => import("../pages/hr/payroll/salary/module/screens"),
  "DashboardPage"
);
export const SalaryComponentsPage = lazyNamed(
  () => import("../pages/hr/payroll/salary/module/screens"),
  "ComponentsPage"
);
export const SalarySiteSetupPage = lazyNamed(
  () => import("../pages/hr/payroll/salary/module/screens"),
  "SiteSetupPage"
);
export const SalaryEmployeesPage = lazyNamed(
  () => import("../pages/hr/payroll/salary/module/screens"),
  "EmployeesPage"
);
export const SalaryEmployeeDetailPage = lazyNamed(
  () => import("../pages/hr/payroll/salary/module/screens"),
  "EmployeeDetailPage"
);
export const SalaryProcessPage = lazyNamed(
  () => import("../pages/hr/payroll/salary/module/screens"),
  "ProcessPage"
);
export const SalarySlipsPage = lazyNamed(
  () => import("../pages/hr/payroll/salary/module/screens"),
  "SlipsPage"
);
export const SalaryRevisionsPage = lazyNamed(
  () => import("../pages/hr/payroll/salary/module/screens"),
  "RevisionsPage"
);
export const SalaryReportsPage = lazyNamed(
  () => import("../pages/hr/payroll/salary/module/screens"),
  "ReportsPage"
);
export const EmployeePayrollList = lazy(() => import("../pages/hr/payroll/salary/EmployeePayrollList"));
export const SalaryEmployeeMaster = lazy(() => import("../pages/hr/payroll/salary/EmployeeMaster"));
export const SalaryEmployeeMasterProfile = lazy(() => import("../pages/hr/payroll/salary/EmployeeMasterProfile"));
export const EmployeePayrollProfile = lazy(() => import("../pages/hr/payroll/salary/EmployeePayrollProfile"));
export const PayrollRunPage = lazy(() => import("../pages/hr/payroll/salary/PayrollRun"));
export const SiteFormulaSetup = lazy(() => import("../pages/hr/payroll/salary/SiteFormulaSetup"));
export const FormulaLibrary = lazy(() => import("../pages/hr/payroll/salary/FormulaLibrary"));
export const PayrollManualInputs = lazy(() => import("../pages/hr/payroll/salary/ManualInputs"));
export const StatutoryPF = lazy(() => import("../pages/hr/payroll/salary/statutory/PF"));
export const StatutoryESIC = lazy(() => import("../pages/hr/payroll/salary/statutory/ESIC"));
export const StatutoryPT = lazy(() => import("../pages/hr/payroll/salary/statutory/PT"));
export const StatutoryTDS = lazy(() => import("../pages/hr/payroll/salary/statutory/TDS"));
export const LoansRecoveries = lazy(() => import("../pages/hr/payroll/salary/LoansRecoveries"));
export const PayrollRegister = lazy(() => import("../pages/hr/payroll/salary/Register"));
export const PayrollOutputs = lazy(() => import("../pages/hr/payroll/salary/Outputs"));
export const SalaryManagementSettings = lazy(() => import("../pages/hr/payroll/salary/Settings"));
export const SalarySiteMaster = lazy(() => import("../pages/hr/payroll/salary/SiteMaster"));
export const SalaryPayrollPackageBuilder = lazy(() => import("../pages/hr/payroll/salary/PayrollPackageBuilder"));
export const SalaryAttendanceIntegration = lazy(() => import("../pages/hr/payroll/salary/AttendanceIntegration"));
export const SalaryComplianceManagement = lazy(() => import("../pages/hr/payroll/salary/ComplianceManagement"));
export const SalaryPayrollApproval = lazy(() => import("../pages/hr/payroll/salary/PayrollApproval"));
export const SalaryReportsExports = lazy(() => import("../pages/hr/payroll/salary/ReportsExports"));
export const SalaryEmployeeExit = lazy(() => import("../pages/hr/payroll/salary/EmployeeExit"));
export const SalaryFullFinalSettlement = lazy(() => import("../pages/hr/payroll/salary/FullFinalSettlement"));

export const HrSalaryLayout = lazy(() => import("../pages/hr/payroll/salary/SalaryLayout"));
export const HrSalaryDashboard = SalaryManagementDashboard;
export const HrSalaryEmployeeList = lazy(() => import("../pages/hr/payroll/salary/EmployeePayrollList"));
export const HrSalaryEmployeeProfile = lazy(() => import("../pages/hr/payroll/salary/EmployeePayrollProfile"));
export const HrSalaryPayrollRun = lazy(() => import("../pages/hr/payroll/salary/PayrollRun"));
export const HrSalarySiteFormulas = lazy(() => import("../pages/hr/payroll/salary/SiteFormulaSetup"));
export const HrSalaryManualInputs = lazy(() => import("../pages/hr/payroll/salary/ManualInputs"));
export const HrSalaryPF = lazy(() => import("../pages/hr/payroll/salary/statutory/PF"));
export const HrSalaryESIC = lazy(() => import("../pages/hr/payroll/salary/statutory/ESIC"));
export const HrSalaryPT = lazy(() => import("../pages/hr/payroll/salary/statutory/PT"));
export const HrSalaryTDS = lazy(() => import("../pages/hr/payroll/salary/statutory/TDS"));
export const HrSalaryLoans = lazy(() => import("../pages/hr/payroll/salary/LoansRecoveries"));
export const HrSalaryRegister = lazy(() => import("../pages/hr/payroll/salary/Register"));
export const HrSalaryOutputs = lazy(() => import("../pages/hr/payroll/salary/Outputs"));
export const HrSalarySettings = lazy(() => import("../pages/hr/payroll/salary/Settings"));

export const EmployeeOnboardingPage = lazyNamed(
  () => import("../pages/adminOperations/employee/EmployeeOnboardingPage"),
  "EmployeeOnboardingPage"
);
export const EmployeeFnfPage = lazyNamed(
  () => import("../pages/adminOperations/employee/EmployeeFnfPage"),
  "EmployeeFnfPage"
);
export const EmployeePoliciesPage = lazyNamed(
  () => import("../pages/adminOperations/employee/EmployeePoliciesPage"),
  "EmployeePoliciesPage"
);
export const EmployeeAttendanceInputsPage = lazyNamed(
  () => import("../pages/adminOperations/employee/EmployeeAdminPages"),
  "EmployeeAttendanceInputsPage"
);
// export const EmployeeAttendanceSheetsPage = lazyNamed(
//   () => import("../pages/adminOperations/employee/EmployeeAdminPages"),
//   "EmployeeAttendanceSheetsPage"
// );
export const EmployeeLeavesPage = lazyNamed(
  () => import("../pages/adminOperations/employee/EmployeeLeaveInboxPage"),
  "EmployeeLeavesPage"
);
export const AllEmployeesDirectoryPage = lazyNamed(
  () => import("../pages/adminOperations/employee/AllEmployeesDirectoryPage"),
  "AllEmployeesDirectoryPage"
);
export const EmployeeTourApprovalsPage = lazyNamed(
  () => import("../pages/adminOperations/employee/EmployeeTourInboxPage"),
  "EmployeeTourApprovalsPage"
);
// export const EmployeeCompliancePage = lazyNamed(
//   () => import("../pages/adminOperations/employee/EmployeeAdminPages"),
//   "EmployeeCompliancePage"
// );
// export const EmployeeSalaryInputsPage = lazyNamed(
//   () => import("../pages/adminOperations/employee/EmployeeAdminPages"),
//   "EmployeeSalaryInputsPage"
// );
export const EmployeeAttendanceDailyPage = lazyNamed(
  () => import("../pages/adminOperations/employee/EmployeeAttendanceDailyPage"),
  "EmployeeAttendanceDailyPage"
);
export const EmployeeLeaveManagementPage = lazyNamed(
  () => import("../pages/adminOperations/employee/EmployeeLeaveManagementPage"),
  "EmployeeLeaveManagementPage"
);
export const InactiveEmployeesPage = lazyNamed(
  () => import("../pages/adminOperations/employee/InactiveEmployeesPage"),
  "InactiveEmployeesPage"
);

export const OfficialLettersPage = lazyNamed(
  () => import("../pages/adminOperations/employee/OfficialLettersPage"),
  "OfficialLettersPage"
);
export const SurveysListPage = lazy(() => import("../pages/adminOperations/surveys/SurveysListPage"));
export const SurveyEditorPage = lazy(() => import("../pages/adminOperations/surveys/SurveyEditorPage"));
export const SurveyResponsesPage = lazy(() => import("../pages/adminOperations/surveys/SurveyResponsesPage"));
export const NationalPublicHolidaysPage = lazyNamed(
  () => import("../pages/adminOperations/employee/NationalPublicHolidaysPage"),
  "NationalPublicHolidaysPage"
);

// NAV_HIDDEN (Aug 2026): store module
// export const StoreItemMasterPage = lazyNamed(
//   () => import("../pages/adminOperations/store/StoreAdminPages"),
//   "StoreItemMasterPage"
// );
// export const StoreMasterPage = lazyNamed(
//   () => import("../pages/adminOperations/store/StoreAdminPages"),
//   "StoreMasterPage"
// );
// export const StoreSiteStockPage = lazyNamed(
//   () => import("../pages/adminOperations/store/StoreAdminPages"),
//   "StoreSiteStockPage"
// );
// export const StoreIssuePage = lazyNamed(
//   () => import("../pages/adminOperations/store/StoreAdminPages"),
//   "StoreIssuePage"
// );
// export const StoreReturnPage = lazyNamed(
//   () => import("../pages/adminOperations/store/StoreAdminPages"),
//   "StoreReturnPage"
// );
// export const StoreTransferPage = lazyNamed(
//   () => import("../pages/adminOperations/store/StoreAdminPages"),
//   "StoreTransferPage"
// );
// export const StorePlannerPage = lazyNamed(
//   () => import("../pages/adminOperations/store/StoreAdminPages"),
//   "StorePlannerPage"
// );
// export const StoreReconciliationPage = lazyNamed(
//   () => import("../pages/adminOperations/store/StoreAdminPages"),
//   "StoreReconciliationPage"
// );

// NAV_HIDDEN (Aug 2026): gate module
// export const GateEmployeeMovementPage = lazyNamed(
//   () => import("../pages/adminOperations/gate/GateAdminPages"),
//   "GateEmployeeMovementPage"
// );
// export const GateGoodsPage = lazyNamed(
//   () => import("../pages/adminOperations/gate/GateAdminPages"),
//   "GateGoodsPage"
// );
// export const GateVisitorsPage = lazyNamed(
//   () => import("../pages/adminOperations/gate/GateAdminPages"),
//   "GateVisitorsPage"
// );
// export const GateVehiclesPage = lazyNamed(
//   () => import("../pages/adminOperations/gate/GateAdminPages"),
//   "GateVehiclesPage"
// );
// export const GateDeliveryPage = lazyNamed(
//   () => import("../pages/adminOperations/gate/GateAdminPages"),
//   "GateDeliveryPage"
// );
// export const GateSecurityConsolePage = lazyNamed(
//   () => import("../pages/adminOperations/gate/GateAdminPages"),
//   "GateSecurityConsolePage"
// );

export const SalaryDashboardPage = lazy(() => import("../pages/adminOperations/salaryAdmin/SalaryDashboard"));
export const SalaryAdminLayoutPage = lazy(() => import("../pages/adminOperations/salaryAdmin/SalaryAdminLayout"));
export const RulesConsolePage = lazy(() => import("../pages/adminOperations/rulesConsole/RulesConsolePage"));
// NAV_HIDDEN — Salary Master list page; CTC lives on Employee Master
// export const SalaryMasterPage = lazy(() => import("../pages/adminOperations/salaryAdmin/SalaryMaster"));
export const SalaryEmployeeCtcPage = lazy(() => import("../pages/adminOperations/salaryAdmin/SalaryEmployeeCtc"));
export const SalaryProcessingPage = lazy(() => import("../pages/adminOperations/salaryAdmin/SalaryProcessing"));
export const SalaryProcessReportPage = lazy(
  () => import("../pages/adminOperations/salaryAdmin/SalaryProcessReport.jsx")
);
export const PayrollMisRoutePage = lazy(
  () => import("../pages/adminOperations/salaryAdmin/mis/PayrollMisRoute.jsx")
);
export const PettyCashLayoutPage = lazy(
  () => import("../pages/adminOperations/pettyCash/PettyCashLayout.jsx")
);
export const PettyCashDashboardPage = lazy(
  () => import("../pages/adminOperations/pettyCash/PettyCashDashboardPage.jsx")
);
export const OverheadExpenseMasterPage = lazy(
  () => import("../pages/adminOperations/pettyCash/OverheadExpenseMasterPage.jsx")
);
export const DailyExpenseEntryPage = lazy(
  () => import("../pages/adminOperations/pettyCash/DailyExpenseEntryPage.jsx")
);
export const ConferenceRoomsLayoutPage = lazy(
  () => import("../pages/adminOperations/conferenceRooms/ConferenceRoomsLayout.jsx")
);
export const ConferenceRoomsDashboardPage = lazy(
  () => import("../pages/adminOperations/conferenceRooms/DashboardPage.jsx")
);
export const ConferenceRoomsBookPage = lazy(
  () => import("../pages/adminOperations/conferenceRooms/BookRoomPage.jsx")
);
export const ConferenceRoomsMyBookingsPage = lazy(
  () => import("../pages/adminOperations/conferenceRooms/MyBookingsPage.jsx")
);
export const ConferenceRoomsAdminPage = lazy(
  () => import("../pages/adminOperations/conferenceRooms/AdminPage.jsx")
);
export const ProbationReviewsPage = lazy(
  () => import("../pages/adminOperations/probationReviews/ProbationReviewsPage.jsx")
);
export const ProbationReviewDetailPage = lazy(
  () => import("../pages/adminOperations/probationReviews/ProbationReviewDetailPage.jsx")
);
export const PayrollRuleMasterPage = lazy(
  () => import("../pages/adminOperations/salaryAdmin/PayrollRuleMaster.jsx")
);
export const SalaryComponentsMasterPage = lazy(
  () => import("../pages/adminOperations/salaryAdmin/SalaryComponentsMaster.jsx")
);
export const CtcCalculatorPage = lazy(
  () => import("../pages/adminOperations/salaryAdmin/CtcCalculator.jsx")
);

export const CompliancePayrollLayoutPage = lazy(
  () => import("../pages/compliance/payroll/CompliancePayrollLayout")
);
export const ComplianceDashboardPage = lazy(
  () => import("../pages/compliance/payroll/ComplianceDashboard")
);
export const ComplianceFormsPage = lazy(
  () => import("../pages/compliance/payroll/ComplianceForms")
);
export const WageStatutoryFormPage = lazy(
  () => import("../pages/compliance/payroll/WageStatutoryForm")
);
export const CompliancePayrollProcessPage = lazy(
  () => import("../pages/compliance/payroll/CompliancePayrollProcess")
);

// NAV_HIDDEN (Aug 2026): misc admin module
// export const MiscEventsPage = lazyNamed(
//   () => import("../pages/adminOperations/misc/MiscAdminPages"),
//   "MiscEventsPage"
// );
// export const MiscTravelPage = lazyNamed(
//   () => import("../pages/adminOperations/misc/MiscAdminPages"),
//   "MiscTravelPage"
// );
// export const MiscTasksPage = lazyNamed(
//   () => import("../pages/adminOperations/misc/MiscAdminPages"),
//   "MiscTasksPage"
// );

export const FireTenderManufacturing = lazy(() => import("../pages/fireTenderManufacturing/FireTenderManufacturing"));
export const AMC = lazy(() => import("../pages/amc/AMC"));
export const Settings = lazy(() => import("../pages/Settings"));
export const CrmOutreach = lazy(() => import("../pages/crmOutreach/CrmOutreach"));
export const UserManagement = lazy(() => import("../pages/userAccess/UserManagementHub"));
export const SoftwareSubscriptions = lazy(() => import("../pages/SoftwareSubscriptions"));
export const ApiHealthDashboard = lazy(() => import("../pages/apiMonitoring/ApiHealthDashboard"));
export const ItSupportLayout = lazy(() => import("../pages/itSupport/ItSupportLayout"));
export const ItSupportSupportTypeRoute = lazy(() => import("../pages/itSupport/SupportTypeRoute"));
export const ItSupportDashboardPage = lazy(() => import("../pages/itSupport/DashboardPage"));
export const ItSupportRaiseTicketPage = lazy(() => import("../pages/itSupport/RaiseTicketPage"));
export const ItSupportMyTicketsPage = lazy(() => import("../pages/itSupport/MyTicketsPage"));
export const ItSupportTicketQueuePage = lazy(() => import("../pages/itSupport/TicketQueuePage"));
export const ItSupportTicketDetailPage = lazy(() => import("../pages/itSupport/TicketDetailPage"));
export const ItSupportMastersPage = lazy(() => import("../pages/itSupport/MastersPage"));
export const ItSupportReportsPage = lazy(() => import("../pages/itSupport/ReportsPage"));
export const QaLayout = lazy(() => import("../pages/qa/QaLayout"));
export const QaDashboardPage = lazy(() => import("../pages/qa/DashboardPage"));
export const QaRequestsBoardPage = lazy(() => import("../pages/qa/RequestsBoardPage"));
export const QaRequestDetailPage = lazy(() => import("../pages/qa/RequestDetailPage"));
export const QaTestCasesPage = lazy(() => import("../pages/qa/TestCasesPage"));
export const QaTestCaseDetailPage = lazy(() => import("../pages/qa/TestCaseDetailPage"));
export const QaTestCaseFormPage = lazy(() => import("../pages/qa/TestCaseFormPage"));
export const QaExecutionPage = lazy(() => import("../pages/qa/ExecutionPage"));
export const QaDefectsPage = lazy(() => import("../pages/qa/DefectsPage"));
export const QaDefectDetailPage = lazy(() => import("../pages/qa/DefectDetailPage"));
export const QaTraceabilityPage = lazy(() => import("../pages/qa/TraceabilityPage"));
export const QaReleaseGatePage = lazy(() => import("../pages/qa/ReleaseGatePage"));
export const QaAuditTrailPage = lazy(() => import("../pages/qa/AuditTrailPage"));
export const QaStandardsPage = lazy(() => import("../pages/qa/StandardsPage"));
export const QaManualPage = lazy(() => import("../pages/qa/manual/ManualPage"));
export const IndusLmsTrainings = lazy(() => import("../pages/IndusLmsTrainings"));
export const LmsLayout = lazy(() => import("../pages/indusLms/LmsLayout"));
export const LmsAdminCoursesPage = lazy(() => import("../pages/indusLms/AdminCoursesPage"));
export const LmsAdminCourseDetailPage = lazy(() => import("../pages/indusLms/AdminCourseDetailPage"));
export const LmsAdminTemplatesPage = lazy(() => import("../pages/indusLms/AdminTemplatesPage"));
export const LmsMyLearningPage = lazy(() => import("../pages/indusLms/MyLearningPage"));
export const LmsCoursePlayerPage = lazy(() => import("../pages/indusLms/CoursePlayerPage"));
export const LmsExamTakePage = lazy(() => import("../pages/indusLms/ExamTakePage"));
export const LmsCertificateVerifyPage = lazy(() => import("../pages/indusLms/CertificateVerifyPage"));

// Marketing
export const MarketingDashboard = lazy(() => import("../pages/marketing/MarketingDashboard"));
export const LeadDashboard = lazy(() => import("../pages/marketing/LeadDashboard"));
export const LeadMaster = lazy(() => import("../pages/marketing/LeadMaster"));
export const EnquiryMaster = lazy(() => import("../pages/marketing/EnquiryMaster"));
export const QuotationTracker = lazy(() => import("../pages/marketing/QuotationTracker"));
export const CostingSheetList = lazy(() => import("../pages/marketing/CostingSheetList"));
export const CostingSheetDetail = lazy(() => import("../pages/marketing/CostingSheetDetail"));
export const MarketingInternalQuotationList = lazy(() => import("../pages/marketing/InternalQuotationList"));
export const MarketingInternalQuotationForm = lazy(() => import("../pages/marketing/InternalQuotationForm"));
export const QuotationTemplatePage = lazy(() => import("../pages/marketing/QuotationTemplatePage"));
export const FollowUpPlanner = lazy(() => import("../pages/marketing/FollowUpPlanner"));
export const ClientMaster = lazy(() => import("../pages/marketing/ClientMaster"));
export const ProductCatalog = lazy(() => import("../pages/marketing/ProductCatalog"));
export const PurchaseOrders = lazy(() => import("../pages/marketing/PurchaseOrders"));
export const MarketingPoAtGlance = lazy(() => import("../pages/marketing/poAtGlance/MarketingPoAtGlance"));
export const MarketingSignatureConfig = lazy(() => import("../pages/marketing/poAtGlance/MarketingSignatureConfig"));
export const ExpoSeminar = lazy(() => import("../pages/marketing/ExpoSeminar"));
export const GSTUpload = lazy(() => import("../pages/marketing/GSTUpload"));
export const MarketingReports = lazy(() => import("../pages/marketing/MarketingReports"));

// Maintenance
export const MaintenanceDashboard = lazy(() => import("../pages/maintenance/MaintenanceDashboard"));
export const MaintenanceEnquiryMaster = lazy(() => import("../pages/maintenance/enquiryRegister/MaintenanceEnquiryHub"));
export const MaintenanceQuotationTracker = lazy(() => import("../pages/maintenance/QuotationTracker"));
export const MaintenanceCostingSheetList = lazy(() => import("../pages/maintenance/CostingSheetList"));
export const MaintenanceCostingSheetDetail = lazy(() => import("../pages/maintenance/CostingSheetDetail"));
export const MaintenanceInternalQuotationList = lazy(() => import("../pages/maintenance/InternalQuotationList"));
export const MaintenanceInternalQuotationForm = lazy(() => import("../pages/maintenance/InternalQuotationForm"));
export const MaintenanceQuotationTemplatePage = lazy(() => import("../pages/maintenance/QuotationTemplatePage"));
export const MaintenanceFollowUpPlanner = lazy(() => import("../pages/maintenance/FollowUpPlanner"));
export const MaintenanceClientMaster = lazy(() => import("../pages/maintenance/ClientMaster"));
export const MaintenanceProductCatalog = lazy(() => import("../pages/maintenance/ProductCatalog"));
export const MaintenancePurchaseOrders = lazy(() => import("../pages/maintenance/PurchaseOrders"));
export const MaintenanceMmPoEntry = lazy(() => import("../pages/maintenance/MaintenanceMmPoEntry"));
export const MaintenancePoAtGlance = lazy(() => import("../pages/maintenance/poAtGlance/MaintenancePoAtGlance"));
export const MaintenanceSignatureConfig = lazy(() => import("../pages/maintenance/poAtGlance/MaintenanceSignatureConfig"));
export const ProjectsPoAtGlance = lazy(() => import("../pages/projects/poAtGlance/ProjectsPoAtGlance"));
export const ProjectsSignatureConfig = lazy(() => import("../pages/projects/poAtGlance/ProjectsSignatureConfig"));
export const RmPoAtGlance = lazy(() => import("../pages/commercial-rm-mm-amc-iev/poAtGlance/RmPoAtGlance"));
export const RmSignatureConfig = lazy(() => import("../pages/commercial-rm-mm-amc-iev/poAtGlance/RmSignatureConfig"));
export const CommercialPoAtGlance = lazy(() => import("../pages/commercial/poAtGlance/CommercialPoAtGlance"));
export const CommercialSignatureConfig = lazy(() => import("../pages/commercial/poAtGlance/CommercialSignatureConfig"));
export const CommercialFireTenderManagement = lazy(() => import("../pages/commercial/fire-tender-management/FireTenderManagement"));
export const MaintenanceExpoSeminar = lazy(() => import("../pages/maintenance/ExpoSeminar"));
export const MaintenanceGSTUpload = lazy(() => import("../pages/maintenance/GSTUpload"));
export const MaintenanceReports = lazy(() => import("../pages/maintenance/MaintenanceReports"));
