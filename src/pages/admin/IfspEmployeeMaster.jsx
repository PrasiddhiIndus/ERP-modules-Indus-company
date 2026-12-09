import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../../lib/supabase';
import {
  EMPLOYMENT_TYPE_OPTIONS,
  nextEmployeeSystemId,
  normalizeEmploymentType,
  inferEmploymentTypeFromEmployeeId,
  resolveEmployeeIdOnTypeChange,
  resolveEmployeeIdForSave,
  validateEmployeeIdentifiers,
  isEmployeeIdTaken,
  isEmpCodeTaken,
  employmentTypeLabel,
  computeIfsplExperienceYears,
  computeTotalExperienceYears,
  isOnboardingStatus,
} from '../../utils/employeeMasterReminders';
import {
  isActiveEmployeeRow,
  suggestNextHierarchySortOrder,
  validateEmployeeHierarchy,
} from '../../lib/employeeHierarchy';
import { formatDateDdMmYyyy } from '../../utils/dateDisplay';
import { syncScopeDraftBankFromMaster } from '../adminOperations/salaryAdmin/salaryMonthProcessing';
import { dbListFormulaOverrideEmployeeIds } from '../adminOperations/salaryAdmin/salaryDb';
import {
  FORMULA_OVERRIDE_EVENT,
  localOverrideIdSet,
} from '../adminOperations/salaryAdmin/ctcProfileFormulas';
import { normalizeAttendanceEmpCode } from '../../lib/attendanceDaily';
import { parseSalaryBankImportFile } from '../../lib/salaryBankExcel';
import { applySalaryBankImportToMaster } from '../../lib/salaryBankImportApply';
import * as XLSX from 'xlsx';
import FormDateInput from "../../components/FormDateInput";
import { 
  Users, 
  Plus, 
  Edit, 
  Trash2, 
  Search, 
  Filter,
  Download,
  Eye,
  Calendar,
  MapPin,
  User,
  UserPlus,
  Phone,
  Mail,
  Building,
  GraduationCap,
  Briefcase,
  DollarSign,
  CheckCircle,
  XCircle,
  AlertTriangle,
  History,
  FileText,
  Heart,
  Gift,
  Clock,
  Upload,
  FileDown,
  X
} from 'lucide-react';
import { toast } from '../../lib/toast';
import EmployeeMasterPersonalForm from './employeeMaster/EmployeeMasterPersonalForm';
import EmployeeMasterHistoryDrawer from './employeeMaster/EmployeeMasterHistoryDrawer';
import EmployeeMasterImportModal from './employeeMaster/EmployeeMasterImportModal';
import {
  downloadEmployeeMasterSampleSheet,
  buildEmployeeMasterImportPreview,
  collectEmployeeMasterHeaderFields,
  isFullEmployeeMasterSheet,
  EMPLOYEE_MASTER_SHEET_FIELDS,
  EMPLOYEE_MASTER_IMPORT_PRESERVE_ON_UPDATE,
} from './employeeMaster/employeeMasterSheetImport';
import { Modal } from '../../components/erpUi';
import { confirmDialog, promptDialog } from "../../lib/dialog";

function isInHouseEmployeeType(row) {
  const value = String(row?.employee_type ?? "").trim().toLowerCase();
  if (!value) return true;
  return value === "in_house";
}

/** Default list view — identify and act on employees without exposing the full master record. */
const EMPLOYEE_LIST_SUMMARY_FIELDS = new Set([
  "employee_id",
  "employment_type",
  "employee_code",
  "full_name",
  "age",
  "date_of_joining",
  "designation",
  "department",
  "status",
]);

const DEPARTMENT_FILTER_STORAGE_KEY = 'ifsp_employee_master_department_filter';

function readStoredDepartmentFilter() {
  try {
    const stored = sessionStorage.getItem(DEPARTMENT_FILTER_STORAGE_KEY);
    if (stored == null || stored === '') return 'All';
    return stored;
  } catch {
    return 'All';
  }
}

function persistDepartmentFilter(value) {
  try {
    if (!value || value === 'All') {
      sessionStorage.removeItem(DEPARTMENT_FILTER_STORAGE_KEY);
      return;
    }
    sessionStorage.setItem(DEPARTMENT_FILTER_STORAGE_KEY, value);
  } catch {
    /* ignore quota / private-mode failures */
  }
}

const EMPLOYEE_FIELD_LABELS = {
  employee_id: "Machine ID",
  employment_type: "Employment type",
  employee_code: "Employee code",
  age: "Age",
  full_name: "Full name",
  gender: "Gender",
  date_of_joining: "Date of joining",
  confirmation_date: "Date of confirmation",
  designation: "Designation",
  department: "Department",
  location: "Location",
  date_of_birth: "Date of birth",
  date_of_anniversary: "Anniversary",
  blood_group: "Blood group",
  aadhar_no: "Aadhar",
  pan_card_no: "PAN",
  religion: "Religion",
  father_name: "Father name",
  mother_name: "Mother name",
  spouse_name: "Spouse name",
  son_details: "Son details",
  daughter_details: "Daughter details",
  address: "Address",
  full_address: "Full address",
  personal_no: "Personal phone",
  emergency_no: "Emergency contact",
  identification_mark: "Identification mark",
  educational_qualification: "Qualification",
  other_experience: "Other experience (yrs)",
  ifspl_experience: "IFSPL experience (yrs)",
  years_of_experience: "Total experience (yrs)",
  date_of_leaving: "Date of leaving",
  status: "Status",
};

const thBase =
  'px-3 py-2.5 text-[10px] font-semibold text-gray-600 uppercase tracking-wide whitespace-nowrap border-b border-gray-200 align-middle';
const th = `${thBase} text-left`;
const thCenter = `${thBase} text-center`;
const tdBase = 'px-3 py-2 text-xs text-gray-900 align-middle';
const td = `${tdBase} whitespace-nowrap max-w-[200px] truncate`;
const tdCenter = `${tdBase} text-center tabular-nums whitespace-nowrap`;
const tdDate = `${tdBase} text-center whitespace-nowrap tabular-nums`;
const filterInputClass =
  'h-10 px-2.5 text-sm border border-gray-300 rounded-lg bg-white focus:ring-2 focus:ring-blue-500 focus:border-transparent';
const filterSelectClass = `${filterInputClass} w-auto max-w-full flex-none appearance-auto`;

function compareEmployeeSortField(a, b, field, direction) {
  const asc = direction === 'asc';
  let av = a?.[field];
  let bv = b?.[field];

  if (field === 'date_of_joining' || field === 'confirmation_date' || field === 'date_of_birth' || field === 'date_of_anniversary' || field === 'date_of_leaving') {
    const ad = av ? new Date(av).getTime() : 0;
    const bd = bv ? new Date(bv).getTime() : 0;
    if (ad === bd) return 0;
    return asc ? ad - bd : bd - ad;
  }

  if (field === 'other_experience' || field === 'ifspl_experience' || field === 'years_of_experience' || field === 'age') {
    if (field === 'ifspl_experience') {
      av = computeIfsplExperienceYears(a?.date_of_joining);
      bv = computeIfsplExperienceYears(b?.date_of_joining);
    } else if (field === 'years_of_experience') {
      av = computeTotalExperienceYears(a?.date_of_joining, a?.other_experience);
      bv = computeTotalExperienceYears(b?.date_of_joining, b?.other_experience);
    } else if (field === 'age') {
      av = computeAgeFromDob(a?.date_of_birth);
      bv = computeAgeFromDob(b?.date_of_birth);
    }
    const an = av == null || av === '' ? null : Number(av);
    const bn = bv == null || bv === '' ? null : Number(bv);
    if (an == null && bn == null) return 0;
    if (an == null) return asc ? 1 : -1;
    if (bn == null) return asc ? -1 : 1;
    if (an === bn) return 0;
    return asc ? an - bn : bn - an;
  }

  const as = String(av ?? '').toLowerCase();
  const bs = String(bv ?? '').toLowerCase();
  if (as === bs) return 0;
  if (as < bs) return asc ? -1 : 1;
  return asc ? 1 : -1;
}

/** Whole years from date_of_birth to today (null if DOB missing/invalid). */
function computeAgeFromDob(dateOfBirth) {
  if (!dateOfBirth) return null;
  const dob = new Date(dateOfBirth);
  if (Number.isNaN(dob.getTime())) return null;
  const today = new Date();
  let age = today.getFullYear() - dob.getFullYear();
  const monthDiff = today.getMonth() - dob.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < dob.getDate())) {
    age -= 1;
  }
  return age >= 0 ? age : null;
}

const DOJ_MONTH_OPTIONS = [
  { value: "All", label: "Any" },
  { value: "1", label: "January" },
  { value: "2", label: "February" },
  { value: "3", label: "March" },
  { value: "4", label: "April" },
  { value: "5", label: "May" },
  { value: "6", label: "June" },
  { value: "7", label: "July" },
  { value: "8", label: "August" },
  { value: "9", label: "September" },
  { value: "10", label: "October" },
  { value: "11", label: "November" },
  { value: "12", label: "December" },
];

/** Parse DOJ into local calendar month (1–12) and year, or null if missing/invalid. */
function parseDojParts(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    if (!Number.isFinite(year) || month < 1 || month > 12) return null;
    return { year, month };
  }
  const d = new Date(text);
  if (Number.isNaN(d.getTime())) return null;
  return { year: d.getFullYear(), month: d.getMonth() + 1 };
}

const IfspEmployeeMaster = ({ embedded = false }) => {
  const navigate = useNavigate();
  const [employees, setEmployees] = useState([]);
  const [formulaProfileIds, setFormulaProfileIds] = useState(() => localOverrideIdSet());
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingEmployee, setEditingEmployee] = useState(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [dojMonthFilter, setDojMonthFilter] = useState('All');
  const [dojYearFilter, setDojYearFilter] = useState('All');
  const [departmentFilter, setDepartmentFilter] = useState(readStoredDepartmentFilter);
  const [designationFilter, setDesignationFilter] = useState('All');
  const [employmentTypeFilter, setEmploymentTypeFilter] = useState('All');
  const [statusFilter, setStatusFilter] = useState('Active');
  const [sortField, setSortField] = useState('employee_id');
  const [sortDirection, setSortDirection] = useState('asc');
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage] = useState(50);
  const [importBusy, setImportBusy] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [showAllTableColumns, setShowAllTableColumns] = useState(false);
  const [historyEmployee, setHistoryEmployee] = useState(null);
  const [importPreview, setImportPreview] = useState(null);
  const [importConfirmBusy, setImportConfirmBusy] = useState(false);
  const [showImportMenu, setShowImportMenu] = useState(false);
  const fileInputRef = useRef(null);
  const bankFileInputRef = useRef(null);
  const tableScrollRef = useRef(null);

  const deleteAllEmployees = async () => {
    if (!(await confirmDialog({ title: "Delete all employees", message: 'Delete ALL employee rows? This cannot be undone.', confirmLabel: "Delete all", tone: "danger" }))) return;
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        toast.warning('Session expired. Please log in again.');
        return;
      }
      const { error } = await supabase
        .from('admin_ifsp_employee_master')
        .delete()
        .not('id', 'is', null);
      if (error) throw error;
      setEmployees([]);
      setCurrentPage(1);
      toast.success('All employees deleted.');
    } catch (e) {
      console.error('Delete all failed:', e);
      toast.error(e?.message || 'Failed to delete employees.');
    }
  };

  const emptyForm = () => ({
    employee_id: '',
    employment_type: 'permanent',
    employee_code: '',
    timestamp: '',
    full_name: '',
    gender: '',
    date_of_joining: '',
    confirmation_date: '',
    designation: '',
    designation_other: '',
    date_of_birth: '',
    date_of_anniversary: '',
    blood_group: '',
    aadhar_no: '',
    pan_card_no: '',
    religion: '',
    father_name: '',
    mother_name: '',
    spouse_name: '',
    son_name: '',
    son_dob: '',
    daughter_name: '',
    daughter_dob: '',
    son_details: '',
    daughter_details: '',
    address: '',
    full_address: '',
    personal_no: '',
    emergency_no: '',
    identification_mark: '',
    years_of_experience: '',
    qualification: '',
    educational_qualification: '',
    attachments: [],
    birthday_reminder: true,
    anniversary_reminder: true,
    department: '',
    other_experience: '',
    ifspl_experience: '',
    date_of_leaving: '',
    status: 'Active',
    status_reason: '',
    location: '',
    uan_no: '',
    esic_no: '',
    bank_name: '',
    bank_account_no: '',
    ifsc_code: '',
    email_id: '',
    marital_status: '',
    l1_manager_code: '',
    l1_manager_name: '',
    l2_manager_code: '',
    l2_manager_name: '',
    hierarchy_sort_order: '',
  });

  const [formData, setFormData] = useState(emptyForm);

  const managerCandidates = useMemo(() => {
    const excludeId = editingEmployee?.id;
    return (employees || [])
      .filter((row) => isActiveEmployeeRow(row))
      .filter((row) => !excludeId || row.id !== excludeId)
      .sort((a, b) =>
        String(a.full_name || '').localeCompare(String(b.full_name || ''), undefined, {
          sensitivity: 'base',
        })
      );
  }, [employees, editingEmployee?.id]);

  // Distinct department values that actually exist in the employee records.
  const departmentsFromData = useMemo(() => {
    const seen = new Map();
    (employees || []).forEach((row) => {
      const value = String(row?.department || '').trim();
      if (!value) return;
      const key = value.toLowerCase();
      if (!seen.has(key)) seen.set(key, value);
    });
    return Array.from(seen.values()).sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: 'base' })
    );
  }, [employees]);

  const designationsFromData = useMemo(() => {
    const seen = new Map();
    (employees || []).forEach((row) => {
      const value = String(row?.designation || '').trim();
      if (!value) return;
      const key = value.toLowerCase();
      if (!seen.has(key)) seen.set(key, value);
    });
    return Array.from(seen.values()).sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: 'base' })
    );
  }, [employees]);

  const statusesFromData = useMemo(() => {
    const seen = new Map([['active', 'Active'], ['inactive', 'Inactive']]);
    (employees || []).forEach((row) => {
      const value = String(row?.status || '').trim();
      if (!value) return;
      const key = value.toLowerCase();
      if (!seen.has(key)) seen.set(key, value);
    });
    return Array.from(seen.values());
  }, [employees]);

  /** Distinct DOJ years from employee records (newest first). */
  const dojYearsFromData = useMemo(() => {
    const years = new Set();
    (employees || []).forEach((row) => {
      if (!isInHouseEmployeeType(row)) return;
      const parts = parseDojParts(row?.date_of_joining);
      if (parts?.year) years.add(parts.year);
    });
    return Array.from(years).sort((a, b) => b - a);
  }, [employees]);

  const statusCounts = useMemo(() => {
    const counts = { all: 0 };
    (employees || []).forEach((row) => {
      if (!isInHouseEmployeeType(row)) return;
      counts.all += 1;
      const key = isActiveEmployeeRow(row) ? 'active' : String(row?.status || '').trim().toLowerCase();
      counts[key] = (counts[key] || 0) + 1;
    });
    return counts;
  }, [employees]);

  const designations = [
    'Manager', 'Senior Manager', 'Assistant Manager', 'Executive', 'Senior Executive',
    'Team Lead', 'Supervisor', 'Coordinator', 'Analyst', 'Specialist', 'Trainee', 'Other'
  ];

  const resolveDesignationForSave = (designation, designationOther) => {
    if (designation === 'Other') {
      const custom = String(designationOther || '').trim();
      return custom || null;
    }
    return designation || null;
  };

  const designationFieldsFromStored = (stored) => {
    const value = String(stored || '').trim();
    if (!value) return { designation: '', designation_other: '' };
    if (designations.includes(value)) return { designation: value, designation_other: '' };
    return { designation: 'Other', designation_other: value };
  };

  const genders = ['Male', 'Female', 'Other'];
  const bloodGroups = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
  const religions = ['Hindu', 'Muslim', 'Christian', 'Sikh', 'Buddhist', 'Jain', 'Other'];
  const maritalStatuses = ['Single', 'Married', 'Widowed', 'Divorced', 'Other'];
  const statusOptions = ['Active', 'Inactive'];

  /** Same columns as Import sample / Export Excel (shared constant). */
  const EMPLOYEE_EXPORT_FIELDS = EMPLOYEE_MASTER_SHEET_FIELDS;

  const openAddForm = () => {
    setEditingEmployee(null);
    setShowForm(true);
  };

  const openEmployeeProfile = (employee) => {
    if (!employee?.id) return;
    navigate(`/app/admin/employee/master/${employee.id}`);
  };

  const handleEmploymentTypeChange = (type) => {
    const normalized = normalizeEmploymentType(type);
    if (editingEmployee) {
      const originalType = normalizeEmploymentType(
        editingEmployee.employment_type || inferEmploymentTypeFromEmployeeId(editingEmployee.employee_id),
      );
      if (normalized === originalType) {
        setFormData((prev) => ({
          ...prev,
          employment_type: normalized,
          employee_id: editingEmployee.employee_id || '',
        }));
        return;
      }
      const resolved = resolveEmployeeIdOnTypeChange(employees, editingEmployee, normalized);
      setFormData((prev) => ({
        ...prev,
        employment_type: normalized,
        employee_id: resolved.employee_id,
      }));
      return;
    }
    setFormData((prev) => ({
      ...prev,
      employment_type: normalized,
      employee_id: nextEmployeeSystemId(employees, normalized),
    }));
  };

  const normalizeHeader = (s) =>
    String(s || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '_')
      .replace(/[^\w]/g, '');

  const blankImportVal = (v) => {
    const s = String(v ?? '').trim();
    return (
      !s ||
      s === '-' ||
      /^n\/?a$/i.test(s) ||
      s.toLowerCase() === 'null' ||
      /^#+$/.test(s)
    );
  };

  const cellText = (v) => {
    if (v == null || v === '') return '';
    if (typeof v === 'number' && Number.isFinite(v)) {
      // Keep long bank/UAN numbers intact (avoid scientific notation)
      if (Math.abs(v) >= 1e11) return String(Math.round(v));
      if (Number.isInteger(v)) return String(v);
      return String(v);
    }
    return String(v).trim();
  };

  /** ESIC NA / Exempted → store Exempted; blank stays blank. */
  const normEsicField = (v) => {
    const s = cellText(v).replace(/\s+/g, ' ').trim();
    if (!s || s === '-' || /^null$/i.test(s) || /^nil$/i.test(s) || /^#+$/.test(s)) return '';
    if (/^n\/?a$/i.test(s) || /^exempted$/i.test(s)) return 'Exempted';
    return s;
  };

  const normAccountField = (v, { upper = false } = {}) => {
    if (blankImportVal(v)) return '';
    const s = cellText(v).replace(/\s+/g, ' ');
    return upper ? s.toUpperCase() : s;
  };

  const findEmployeeByCode = (list, code) => {
    const raw = cellText(code);
    if (!raw) return null;
    const norm = normalizeAttendanceEmpCode(raw);
    const normKey = /^\d+$/.test(norm)
      ? norm
      : norm.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^([A-Z]+)(\d+)$/, '$1-$2');
    const hits = (list || []).filter((e) => {
      const cRaw = String(e.employee_code || '').trim();
      if (!cRaw) return false;
      const c = normalizeAttendanceEmpCode(cRaw);
      const cKey = /^\d+$/.test(c)
        ? c
        : c.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^([A-Z]+)(\d+)$/, '$1-$2');
      return cKey === normKey;
    });
    if (!hits.length) return null;
    // Prefer FTC-41 (hyphen) over FTC 41 (space)
    hits.sort((a, b) => {
      const aH = String(a.employee_code || '').includes('-') ? 1 : 0;
      const bH = String(b.employee_code || '').includes('-') ? 1 : 0;
      return bH - aH;
    });
    return hits[0];
  };

  const mapImportHeaderToField = (key) => {
    const k = normalizeHeader(key);
    const dict = {
      ifspl_employee_system_id: 'employee_id',
      employment_type: 'employment_type',
      employee_type: 'employment_type',
      employee_code: 'employee_code',
      emp_code: 'employee_code',
      code: 'employee_code',
      timestamp: 'timestamp',
      full_name: 'full_name',
      name_of_employee: 'full_name',
      name_of_member: 'full_name',
      member_name: 'full_name',
      employee_name: 'full_name',
      name: 'full_name',
      gender: 'gender',
      date_of_joining: 'date_of_joining',
      confirmation_date: 'confirmation_date',
      date_of_confirmation: 'confirmation_date',
      confirmation: 'confirmation_date',
      designation: 'designation',
      department: 'department',
      date_of_birth: 'date_of_birth',
      date_of_anniversary: 'date_of_anniversary',
      blood_group: 'blood_group',
      aadhar_no: 'aadhar_no',
      pan_card_no: 'pan_card_no',
      religion: 'religion',
      father_name: 'father_name',
      mother_name: 'mother_name',
      spouse_name: 'spouse_name',
      son_details: 'son_details',
      daughter_details: 'daughter_details',
      present_address: 'address',
      address: 'address',
      permanent_address: 'full_address',
      full_address: 'full_address',
      location: 'location',
      personal_no: 'personal_no',
      emergency_no: 'emergency_no',
      identification_mark: 'identification_mark',
      years_of_experience: 'years_of_experience',
      educational_qualification: 'educational_qualification',
      qualification: 'educational_qualification',
      attachments: 'attachments',
      other_experience: 'other_experience',
      ifspl_experience: 'ifspl_experience',
      date_of_leaving: 'date_of_leaving',
      activeinactive: 'status',
      active_inactive: 'status',
      status: 'status',
      email_id: 'email_id',
      email: 'email_id',
      marital_status: 'marital_status',
      // Salary account sheet columns
      uan_number: 'uan_no',
      uan_no: 'uan_no',
      uan: 'uan_no',
      esic_number: 'esic_no',
      esic_no: 'esic_no',
      esic: 'esic_no',
      ac_number: 'bank_account_no',
      a_c_number: 'bank_account_no',
      a_c_no: 'bank_account_no',
      ac_no: 'bank_account_no',
      account_number: 'bank_account_no',
      account_no: 'bank_account_no',
      bank_account_no: 'bank_account_no',
      bank_account_number: 'bank_account_no',
      bank_ac: 'bank_account_no',
      bank_a_c: 'bank_account_no',
      ifsc_code: 'ifsc_code',
      ifsc: 'ifsc_code',
      ifsccode: 'ifsc_code',
      bank_name: 'bank_name',
      empcode: 'employee_code',
      empee_code: 'employee_code',
      emp_ee_code: 'employee_code',
    };
    return dict[k] || null;
  };

  /** Sheet like: Employee Code | Name | UAN | ESIC | A/c number | IFSC (Dept/Desig OK). */
  const isSalaryAccountsSheet = (headerFields) => {
    const hasCode = headerFields.has('employee_code');
    const hasAccountBits =
      headerFields.has('uan_no') ||
      headerFields.has('esic_no') ||
      headerFields.has('bank_account_no') ||
      headerFields.has('ifsc_code');
    // Full personal master sheets usually include these — keep them on the full-import path
    const looksLikeFullMaster =
      headerFields.has('father_name') ||
      headerFields.has('aadhar_no') ||
      headerFields.has('pan_card_no') ||
      headerFields.has('date_of_birth') ||
      headerFields.has('personal_no') ||
      headerFields.has('address');
    return hasCode && hasAccountBits && !looksLikeFullMaster;
  };

  const importSalaryAccountDetails = async (rawRows, user) => {
    const existing = [...(employees || [])];
    let updated = 0;
    let created = 0;
    let unchanged = 0;
    let skipped = 0;
    let failed = 0;
    const createdCodes = [];
    const failedCodes = [];

    const ACCOUNT_KEYS = ['uan_no', 'esic_no', 'bank_account_no', 'ifsc_code'];
    const todayYmd = new Date().toISOString().slice(0, 10);

    const inferTypeFromCode = (code) => {
      const c = String(code || '').trim();
      if (/^ftc[-_]?\d+/i.test(c) || /^c-\d+/i.test(c)) return 'contract';
      if (/^v-\d+/i.test(c)) return 'voucher';
      return 'permanent';
    };

    for (let idx = 0; idx < rawRows.length; idx += 1) {
      const r = rawRows[idx] || {};
      const out = {};
      Object.entries(r).forEach(([k, v]) => {
        const field = mapImportHeaderToField(k);
        if (!field) return;
        out[field] = v;
      });

      const empCodeRaw = cellText(out.employee_code);
      if (!empCodeRaw) {
        skipped += 1;
        continue;
      }

      const incoming = {
        uan_no: normAccountField(out.uan_no).replace(/\s+/g, ''),
        esic_no: normEsicField(out.esic_no),
        bank_account_no: normAccountField(out.bank_account_no).replace(/\s+/g, ''),
        ifsc_code: normAccountField(out.ifsc_code, { upper: true }).replace(/\s+/g, ''),
      };
      const sheetName = cellText(out.full_name);
      const hasAnyAccount = ACCOUNT_KEYS.some((k) => Boolean(incoming[k]));
      if (!hasAnyAccount && !sheetName) {
        skipped += 1;
        continue;
      }

      let emp = findEmployeeByCode(existing, empCodeRaw);

      // No profile yet → create a basic Employee Master row so Personal details + Salary Processing can use it
      if (!emp?.id) {
        try {
          const employment_type = normalizeEmploymentType(inferTypeFromCode(empCodeRaw));
          const employee_id = nextEmployeeSystemId(existing, employment_type);
          const insertPayload = {
            // Keep sheet code as typed (0001 / FTC 06). Do not rewrite later on update.
            employee_code: empCodeRaw,
            employee_id,
            employment_type,
            full_name: sheetName || `Employee ${empCodeRaw}`,
            designation: 'Other',
            department: 'Other',
            date_of_joining: todayYmd,
            status: 'Active',
            uan_no: incoming.uan_no || null,
            esic_no: incoming.esic_no || null,
            bank_account_no: incoming.bank_account_no || null,
            ifsc_code: incoming.ifsc_code || null,
            created_by: user.email || '',
            updated_by: user.email || '',
            updated_at: new Date().toISOString(),
          };
          const { data: inserted, error } = await supabase
            .from('admin_ifsp_employee_master')
            .insert(insertPayload)
            .select('*')
            .single();
          if (error) throw error;
          emp = inserted;
          existing.push(inserted);
          syncScopeDraftBankFromMaster(inserted.id, {
            account_no: inserted.bank_account_no,
            ifsc: inserted.ifsc_code,
          });
          created += 1;
          if (createdCodes.length < 8) createdCodes.push(empCodeRaw);
        } catch (createErr) {
          console.error('Salary account import: create failed', empCodeRaw, createErr);
          failed += 1;
          if (failedCodes.length < 8) failedCodes.push(empCodeRaw);
        }
        continue;
      }

      const patch = {};
      for (const key of ACCOUNT_KEYS) {
        const nextVal = incoming[key];
        if (!nextVal) continue; // sheet blank → leave master as-is
        const curVal =
          key === 'ifsc_code'
            ? normAccountField(emp[key], { upper: true }).replace(/\s+/g, '')
            : key === 'bank_account_no'
              ? normAccountField(emp[key]).replace(/\s+/g, '')
              : normAccountField(emp[key]);
        if (!curVal || curVal !== nextVal) {
          patch[key] = nextVal;
        }
      }
      if (!Object.keys(patch).length) {
        unchanged += 1;
        continue;
      }

      const payload = {
        ...patch,
        updated_by: user.email || '',
        updated_at: new Date().toISOString(),
      };
      const { data: updatedRow, error } = await supabase
        .from('admin_ifsp_employee_master')
        .update(payload)
        .eq('id', emp.id)
        .select('id, bank_account_no, ifsc_code, uan_no, esic_no, full_name')
        .single();
      if (error) {
        console.error('Salary account import: update failed', empCodeRaw, error);
        failed += 1;
        if (failedCodes.length < 8) failedCodes.push(empCodeRaw);
        continue;
      }

      Object.assign(emp, updatedRow || patch);
      syncScopeDraftBankFromMaster(emp.id, {
        account_no: emp.bank_account_no,
        ifsc: emp.ifsc_code,
      });
      updated += 1;
    }

    await fetchEmployees();
    setCurrentPage(1);

    const parts = [];
    if (updated) parts.push(`${updated} profile(s) updated`);
    if (created) {
      parts.push(
        `${created} new profile(s) created${
          createdCodes.length
            ? ` (${createdCodes.join(', ')}${created > createdCodes.length ? '…' : ''})`
            : ''
        }`
      );
    }
    if (unchanged) parts.push(`${unchanged} already up to date`);
    if (failed) {
      parts.push(
        `${failed} failed${
          failedCodes.length
            ? ` (${failedCodes.join(', ')}${failed > failedCodes.length ? '…' : ''})`
            : ''
        }`
      );
    }
    if (skipped) parts.push(`${skipped} blank row(s) skipped`);

    if (!updated && !created && !unchanged) {
      toast.error(parts.join(' · ') || 'No salary account rows could be saved.');
      return;
    }
    if (failed && (updated || created)) {
      toast.success(parts.join(' · '));
      return;
    }
    if (failed && !updated && !created) {
      toast.error(parts.join(' · ') || 'Could not save salary account details.');
      return;
    }
    toast.success(parts.join(' · ') || 'Salary account details saved to Employee Master.');
  };

  const parseExcelDate = (v) => {
    if (!v) return null;
    if (typeof v === 'string') {
      const s = v.trim();
      if (!s || s === '-' || s.toLowerCase() === 'na' || s.toLowerCase() === 'n/a') return null;
    }
    if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
    if (typeof v === 'number') {
      const dt = XLSX.SSF.parse_date_code(v);
      if (dt?.y && dt?.m && dt?.d) {
        const mm = String(dt.m).padStart(2, '0');
        const dd = String(dt.d).padStart(2, '0');
        return `${dt.y}-${mm}-${dd}`;
      }
    }
    const d = new Date(v);
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
    const str = String(v).trim();
    // Support DD-MM-YYYY or DD/MM/YYYY
    const m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(str);
    if (m) {
      const dd = String(m[1]).padStart(2, '0');
      const mm = String(m[2]).padStart(2, '0');
      const yy = m[3];
      return `${yy}-${mm}-${dd}`;
    }
    // Support DD-Mon-YYYY (e.g. 01-Feb-2007)
    // Allow separators: space, '-', '/'
    const m2 = /^(\d{1,2})[\s/-]([A-Za-z]{3,9})[\s/-](\d{2,4})$/.exec(str);
    if (m2) {
      const dd = String(m2[1]).padStart(2, '0');
      const monRaw = String(m2[2]).slice(0, 3).toLowerCase();
      const monMap = {
        jan: '01',
        feb: '02',
        mar: '03',
        apr: '04',
        may: '05',
        jun: '06',
        jul: '07',
        aug: '08',
        sep: '09',
        oct: '10',
        nov: '11',
        dec: '12',
      };
      const mm = monMap[monRaw];
      if (!mm) return null;
      const yearRaw = String(m2[3]);
      const yy = yearRaw.length === 2 ? `20${yearRaw}` : yearRaw;
      return `${yy}-${mm}-${dd}`;
    }
    return null;
  };

  const handleImportBankExcel = async (file) => {
    if (!file) return;
    setImportBusy(true);
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error('Session expired. Please log in again.');

      const bankParsed = await parseSalaryBankImportFile(file, {
        employees: employees || [],
      });
      const bankRowCount =
        (bankParsed.rows?.length || 0) + (bankParsed.unmatched?.length || 0);
      if (!bankRowCount) {
        toast.error(
          (bankParsed.errors || []).join(' ') ||
            'No bank rows found. Use columns: Employee Code, Name, UAN, ESIC, A/c number, IFSC.'
        );
        return;
      }

      const result = await applySalaryBankImportToMaster(bankParsed, {
        employees: employees || [],
        user,
      });
      await fetchEmployees();
      setCurrentPage(1);

      if (!result.updated && !result.created) {
        toast.error(result.message || 'No account details were saved.');
        return;
      }
      toast.success(
        `${result.message}. Open the employee → Personal details to see Account / IFSC / UAN / ESIC.`
      );
    } catch (e) {
      console.error('Bank import failed:', e);
      toast.error(e?.message || 'Bank import failed. Please check the file and try again.');
    } finally {
      setImportBusy(false);
      if (bankFileInputRef.current) bankFileInputRef.current.value = '';
    }
  };

  const handleImportExcel = async (file) => {
    if (!file) return;
    setImportBusy(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Session expired. Please log in again.');

      // Read sheet once — decide full master vs bank/salary before applying anything
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      if (!ws) throw new Error('No sheet found in file.');

      // raw:false keeps long account / UAN numbers as text
      const raw = XLSX.utils.sheet_to_json(ws, { defval: '', raw: false });
      if (!Array.isArray(raw) || raw.length === 0) throw new Error('Excel is empty.');

      const headerFields = collectEmployeeMasterHeaderFields(raw[0] || {});
      const fullMaster = isFullEmployeeMasterSheet(headerFields);

      // Bank / UAN / ESIC-only sheets — never hijack a full Employee Master export/sample
      if (!fullMaster) {
        const bankParsed = await parseSalaryBankImportFile(file, {
          employees: employees || [],
        });
        const bankRowCount =
          (bankParsed.rows?.length || 0) + (bankParsed.unmatched?.length || 0);
        const headerMissing = (bankParsed.errors || []).some((e) =>
          /could not find a header/i.test(String(e))
        );
        const anyAccountValue = [...(bankParsed.rows || []), ...(bankParsed.unmatched || [])].some(
          (r) => r.accountNo || r.ifsc || r.uanNo || r.esicNo
        );

        if (!headerMissing && bankRowCount > 0 && anyAccountValue) {
          const result = await applySalaryBankImportToMaster(bankParsed, {
            employees: employees || [],
            user,
          });
          await fetchEmployees();
          setCurrentPage(1);
          if (!result.updated && !result.created && result.failures?.length) {
            toast.error(result.message);
          } else if (!result.updated && !result.created && !result.unchanged) {
            toast.error(result.message || 'No account details were saved.');
          } else {
            toast.success(
              `${result.message}. Open any employee → Personal details to see Account / IFSC / UAN / ESIC.`
            );
          }
          return;
        }

        if (isSalaryAccountsSheet(headerFields)) {
          await importSalaryAccountDetails(raw, user);
          return;
        }
      }

      // Full Employee Master sheet → preview + selective updates (no blind overwrite)
      const preview = buildEmployeeMasterImportPreview(raw, employees || []);
      if (
        !preview.newEmployees.length &&
        !preview.updates.length &&
        !(preview.errors || []).length
      ) {
        toast.warning(
          preview.skippedBlank
            ? 'No data rows found in the sheet.'
            : 'Nothing to import — all values already match, or the sheet has no mapped columns.'
        );
        return;
      }
      setImportPreview(preview);
    } catch (e) {
      console.error('Import failed:', e);
      toast.error(e?.message || 'Import failed. Please check the file and try again.');
    } finally {
      setImportBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const applyEmployeeMasterImportConfirm = async ({ newEmployees = [], selectedUpdates = [] }) => {
    setImportConfirmBusy(true);
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error('Session expired. Please log in again.');

      const stamp = new Date().toISOString();
      const actor = user.email || '';

      let inserted = 0;
      if (newEmployees.length) {
        const rows = newEmployees.map((n) => ({
          ...n.payload,
          created_by: actor,
          updated_by: actor,
          updated_at: stamp,
        }));
        const chunkSize = 200;
        for (let i = 0; i < rows.length; i += chunkSize) {
          const chunk = rows.slice(i, i + chunkSize);
          const { error } = await supabase
            .from('admin_ifsp_employee_master')
            .upsert(chunk, { onConflict: 'user_id,employee_id' });
          if (error) throw error;
        }
        inserted = rows.length;
      }

      let updated = 0;
      for (const u of selectedUpdates) {
        if (!u?.employeeId || !u.patch || !Object.keys(u.patch).length) continue;
        const existing = (employees || []).find((e) => e.id === u.employeeId);
        const patch = { ...u.patch };
        for (const key of EMPLOYEE_MASTER_IMPORT_PRESERVE_ON_UPDATE) delete patch[key];

        if (patch.educational_qualification != null) {
          patch.qualification = patch.educational_qualification;
        }

        const nextDoj = patch.date_of_joining ?? existing?.date_of_joining;
        const nextOther =
          patch.other_experience !== undefined
            ? patch.other_experience
            : existing?.other_experience;
        if (patch.date_of_joining != null || patch.other_experience !== undefined) {
          patch.ifspl_experience = computeIfsplExperienceYears(nextDoj);
          patch.years_of_experience = computeTotalExperienceYears(nextDoj, nextOther);
        }

        if (patch.status === 'Inactive') {
          const dol = patch.date_of_leaving ?? existing?.date_of_leaving;
          if (!dol) {
            throw new Error(
              `${u.employeeCode || 'Employee'}: Date of Leaving is required when status is Inactive.`
            );
          }
        }

        patch.updated_by = actor;
        patch.updated_at = stamp;

        const { data: saved, error } = await supabase
          .from('admin_ifsp_employee_master')
          .update(patch)
          .eq('id', u.employeeId)
          .select('id, bank_account_no, ifsc_code')
          .maybeSingle();
        if (error) throw error;
        if (!saved) {
          console.warn('Import update returned no row (check access)', u.employeeId);
          continue;
        }
        updated += 1;

        if (
          patch.bank_account_no != null ||
          patch.ifsc_code != null
        ) {
          syncScopeDraftBankFromMaster(u.employeeId, {
            account_no: patch.bank_account_no ?? saved.bank_account_no,
            ifsc: patch.ifsc_code ?? saved.ifsc_code,
          });
        }
      }

      setImportPreview(null);
      await fetchEmployees();
      setCurrentPage(1);

      const bits = [];
      if (inserted) bits.push(`${inserted} added`);
      if (updated) bits.push(`${updated} updated`);
      toast.success(
        bits.length
          ? `${bits.join(' · ')}. Changes appear under Change history for each employee.`
          : 'Import finished — no changes applied.'
      );
    } catch (e) {
      console.error('Import confirm failed:', e);
      toast.error(e?.message || 'Import failed. Please try again.');
    } finally {
      setImportConfirmBusy(false);
    }
  };

  const fetchEmployees = useCallback(async () => {
    try {
      setLoading(true);
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        setEmployees([]);
        return;
      }

      const { data, error } = await supabase
        .from('admin_ifsp_employee_master')
        .select('*')
        .order('employee_id', { ascending: true });

      if (error) throw error;
      setEmployees(data || []);
    } catch (error) {
      console.error('Error fetching employees:', error);
      setEmployees([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchEmployees();
  }, [fetchEmployees]);

  useEffect(() => {
    let cancel = false;
    const refresh = async () => {
      const localIds = localOverrideIdSet();
      let remoteIds = [];
      try {
        remoteIds = await dbListFormulaOverrideEmployeeIds();
      } catch {
        remoteIds = [];
      }
      if (cancel) return;
      const next = new Set(localIds);
      remoteIds.forEach((id) => next.add(String(id)));
      setFormulaProfileIds(next);
    };
    refresh();
    window.addEventListener(FORMULA_OVERRIDE_EVENT, refresh);
    window.addEventListener("focus", refresh);
    return () => {
      cancel = true;
      window.removeEventListener(FORMULA_OVERRIDE_EVENT, refresh);
      window.removeEventListener("focus", refresh);
    };
  }, []);

  useEffect(() => {
    persistDepartmentFilter(departmentFilter);
  }, [departmentFilter]);

  const buildPayload = (userEmail) => {
    const ifsplExperience = computeIfsplExperienceYears(formData.date_of_joining);
    const totalExperience = computeTotalExperienceYears(formData.date_of_joining, formData.other_experience);
    const payload = {
      employee_id: formData.employee_id || null,
      employment_type: normalizeEmploymentType(formData.employment_type),
      employee_code: formData.employee_code || null,
      timestamp: formData.timestamp || null,
      full_name: formData.full_name || null,
      gender: formData.gender || null,
      date_of_joining: formData.date_of_joining || null,
      confirmation_date: formData.confirmation_date || null,
      designation: resolveDesignationForSave(formData.designation, formData.designation_other),
      date_of_birth: formData.date_of_birth || null,
      date_of_anniversary: formData.date_of_anniversary || null,
      blood_group: formData.blood_group || null,
      aadhar_no: formData.aadhar_no || null,
      pan_card_no: formData.pan_card_no || null,
      religion: formData.religion || null,
      father_name: formData.father_name || null,
      mother_name: formData.mother_name || null,
      spouse_name: formData.spouse_name || null,
      son_name: formData.son_name || null,
      son_dob: formData.son_dob || null,
      daughter_name: formData.daughter_name || null,
      daughter_dob: formData.daughter_dob || null,
      son_details: formData.son_details || null,
      daughter_details: formData.daughter_details || null,
      address: formData.address || null,
      full_address: formData.full_address || null,
      personal_no: formData.personal_no || null,
      emergency_no: formData.emergency_no || null,
      identification_mark: formData.identification_mark || null,
      years_of_experience: totalExperience,
      qualification: (formData.educational_qualification || formData.qualification) || null,
      educational_qualification: formData.educational_qualification || null,
      location: formData.location || null,
      uan_no: formData.uan_no || null,
      esic_no: formData.esic_no || null,
      bank_name: formData.bank_name || null,
      bank_account_no: formData.bank_account_no || null,
      ifsc_code: formData.ifsc_code || null,
      email_id: formData.email_id || null,
      marital_status: formData.marital_status || null,
      attachments: Array.isArray(formData.attachments) ? formData.attachments : [],
      birthday_reminder: formData.birthday_reminder !== false,
      anniversary_reminder: formData.anniversary_reminder !== false,
      department: formData.department || null,
      other_experience: formData.other_experience ? parseFloat(formData.other_experience) : null,
      ifspl_experience: ifsplExperience,
      date_of_leaving: formData.date_of_leaving || null,
      status: formData.status || 'Active',
      status_reason: formData.status_reason || null,
      updated_by: userEmail,
      updated_at: new Date().toISOString(),
    };
    return payload;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (formData.designation === 'Other' && !String(formData.designation_other || '').trim()) {
      toast.warning('Enter a designation when Other is selected.');
      return;
    }
    if (formData.status === 'Inactive' && !String(formData.date_of_leaving || '').trim()) {
      toast.warning('Date of Leaving is required for Inactive status.');
      return;
    }
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        toast.warning('Session expired. Please log in again.');
        return;
      }
      const userEmail = user.email || '';
      const excludeDbId = editingEmployee?.id ?? null;

      const hierarchyCheck = validateEmployeeHierarchy(employees, {
        employee_code: formData.employee_code,
        employee_id: formData.employee_id,
        l1_manager_code: formData.l1_manager_code,
        l2_manager_code: formData.l2_manager_code,
        hierarchy_sort_order: formData.hierarchy_sort_order,
      });
      if (!hierarchyCheck.ok) {
        toast.warning(hierarchyCheck.message);
        return;
      }

      if (editingEmployee) {
        const employment_type = normalizeEmploymentType(formData.employment_type);
        const employee_id = resolveEmployeeIdForSave(
          employees,
          employment_type,
          formData.employee_id,
          excludeDbId,
        );
        const idCheck = validateEmployeeIdentifiers(employees, {
          employee_id,
          employee_code: formData.employee_code,
          excludeDbId,
        });
        if (!idCheck.ok) {
          toast.warning(idCheck.message);
          return;
        }

        const payload = {
          ...buildPayload(userEmail),
          employment_type,
          employee_id,
          ...hierarchyCheck.fields,
        };
        const { error } = await supabase
          .from('admin_ifsp_employee_master')
          .update(payload)
          .eq('id', editingEmployee.id);

        if (error) {
          if (error.code === '23505') {
            throw new Error('That employee ID or code is already in use. Change the employee code or switch employment type again.');
          }
          throw error;
        }
        try {
          const { syncEmployeeHierarchyToIndusOne } = await import('../../lib/employeeHierarchySync');
          await syncEmployeeHierarchyToIndusOne(supabase, {
            employeeCode: formData.employee_code,
            l1ManagerCode: hierarchyCheck.fields.l1_manager_code,
            l2ManagerCode: hierarchyCheck.fields.l2_manager_code,
          });
        } catch (syncErr) {
          console.warn('[hierarchy-sync] Indus One sync after employee update:', syncErr?.message || syncErr);
        }
        toast.success('Employee updated.');
        await fetchEmployees();
      } else {
        const employment_type = normalizeEmploymentType(formData.employment_type);
        const employee_id = resolveEmployeeIdForSave(
          employees,
          employment_type,
          formData.employee_id,
        );
        const idCheck = validateEmployeeIdentifiers(employees, {
          employee_id,
          employee_code: formData.employee_code,
        });
        if (!idCheck.ok) {
          toast.warning(idCheck.message);
          return;
        }

        const payload = {
          ...buildPayload(userEmail),
          employment_type,
          employee_id,
          ...hierarchyCheck.fields,
        };
        const { error } = await supabase
          .from('admin_ifsp_employee_master')
          .insert({
            ...payload,
            created_by: userEmail,
          })
          .select()
          .single();

        if (error) {
          if (error.code === '23505') {
            throw new Error('That employee ID or code is already in use. Please save again to get the next available ID.');
          }
          throw error;
        }
        try {
          const { syncEmployeeHierarchyToIndusOne } = await import('../../lib/employeeHierarchySync');
          await syncEmployeeHierarchyToIndusOne(supabase, {
            employeeCode: formData.employee_code,
            l1ManagerCode: hierarchyCheck.fields.l1_manager_code,
            l2ManagerCode: hierarchyCheck.fields.l2_manager_code,
          });
        } catch (syncErr) {
          console.warn('[hierarchy-sync] Indus One sync after employee create:', syncErr?.message || syncErr);
        }
        toast.success('Employee added.');
        await fetchEmployees();
      }

      resetForm();
    } catch (error) {
      console.error('Error saving employee:', error);
      toast.error(error?.message || 'Failed to save employee.');
    }
  };

  const handleEdit = (employee) => {
    openEmployeeProfile(employee);
  };

  const handleDelete = async (id) => {
    if (!(await confirmDialog({ title: "Delete employee", message: 'Are you sure you want to delete this employee?', confirmLabel: "Delete", tone: "danger" }))) return;
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;

      const { error } = await supabase
        .from('admin_ifsp_employee_master')
        .delete()
        .eq('id', id);

      if (error) throw error;
      setEmployees(prev => prev.filter(emp => emp.id !== id));
      toast.success('Employee deleted.');
    } catch (error) {
      console.error('Error deleting employee:', error);
      toast.error(error?.message || 'Failed to delete employee.');
    }
  };

  const handleStatusChange = async (id, newStatus, reason) => {
    try {
      const employee = employees.find((emp) => emp.id === id);
      if (!employee) return;

      let dateOfLeaving = employee.date_of_leaving || '';
      if (newStatus === 'Inactive') {
        if (!String(dateOfLeaving).trim()) {
          const input = await promptDialog({
              title: "Date of Leaving required",
              message: "Date of Leaving is required when deactivating an employee.",
              label: "Enter date (YYYY-MM-DD):",
              placeholder: "YYYY-MM-DD",
              confirmLabel: "Set Inactive",
            });
          if (!input?.trim()) {
            toast.warning('Date of Leaving is required for Inactive status.');
            return;
          }
          if (!/^\d{4}-\d{2}-\d{2}$/.test(input.trim())) {
            toast.warning('Enter a valid date (YYYY-MM-DD).');
            return;
          }
          dateOfLeaving = input.trim();
        }
      }

      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;

      const updatePayload = {
        status: newStatus,
        status_reason: reason || null,
        status_changed_by: user.email,
        status_changed_at: new Date().toISOString(),
        updated_by: user.email,
        updated_at: new Date().toISOString(),
      };
      if (newStatus === 'Inactive' && dateOfLeaving) {
        updatePayload.date_of_leaving = dateOfLeaving;
      }

      const { error } = await supabase
        .from('admin_ifsp_employee_master')
        .update(updatePayload)
        .eq('id', id);

      if (error) throw error;
      setEmployees(prev => prev.map(emp =>
        emp.id === id
          ? {
              ...emp,
              status: newStatus,
              status_reason: reason,
              ...(newStatus === 'Inactive' && dateOfLeaving ? { date_of_leaving: dateOfLeaving } : {}),
            }
          : emp
      ));
      toast.success(`Status changed to ${newStatus}.`);
    } catch (error) {
      console.error('Error updating status:', error);
      toast.error(error?.message || 'Failed to update status.');
    }
  };

  const resetForm = () => {
    setFormData(emptyForm());
    setEditingEmployee(null);
    setShowForm(false);
  };

  const getStatusColor = (status) => {
    switch (status) {
      case 'Active': return 'bg-green-100 text-green-800';
      case 'Inactive': return 'bg-red-100 text-red-800';
      case 'Onboarding': return 'bg-amber-100 text-amber-800';
      default: return 'bg-gray-100 text-gray-800';
    }
  };

  const getStatusIcon = (status) => {
    switch (status) {
      case 'Active': return <CheckCircle className="h-4 w-4" />;
      case 'Inactive':
      case 'Onboarding Cancelled': return <XCircle className="h-4 w-4" />;
      case 'Onboarding': return <UserPlus className="h-4 w-4" />;
      default: return <CheckCircle className="h-4 w-4" />;
    }
  };

  const handleSort = (field) => {
    if (sortField === field) {
      setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortDirection('asc');
    }
    setCurrentPage(1);
  };

  const SortableTh = ({ field, label, center = false }) => {
    const active = sortField === field;
    const cellClass = center ? thCenter : th;
    return (
      <th
        className={`${cellClass} cursor-pointer select-none hover:bg-gray-100`}
        onClick={() => handleSort(field)}
        title={`Sort by ${label}`}
        aria-sort={active ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}
      >
        <span className={`inline-flex items-center gap-1 ${center ? 'justify-center w-full' : ''}`}>
          {label}
          <span className={active ? 'text-gray-900' : 'text-gray-300'}>
            {active ? (sortDirection === 'asc' ? '↑' : '↓') : '↕'}
          </span>
        </span>
      </th>
    );
  };

  const showCol = (field) => showAllTableColumns || EMPLOYEE_LIST_SUMMARY_FIELDS.has(field);
  const colLabel = (field) => EMPLOYEE_FIELD_LABELS[field] || String(field).replace(/_/g, " ");
  const ListTh = ({ field, center = false }) =>
    showCol(field) ? <SortableTh field={field} label={colLabel(field)} center={center} /> : null;
  const ListTd = ({ field, title, children, className: cellClass = td, center = false }) =>
    showCol(field) ? (
      <td className={center ? tdCenter : cellClass} title={title}>
        {children}
      </td>
    ) : null;

  const exportCellValue = (employee, field) => {
    if (field === 'ifspl_experience') {
      return computeIfsplExperienceYears(employee.date_of_joining) ?? '';
    }
    if (field === 'years_of_experience') {
      return computeTotalExperienceYears(employee.date_of_joining, employee.other_experience) ?? '';
    }
    if (field === 'age') {
      const age = computeAgeFromDob(employee.date_of_birth);
      return age != null ? age : '';
    }
    let value = employee[field];
    if (value == null || value === '') return '';
    if (Array.isArray(value) || (typeof value === 'object' && value !== null)) {
      try {
        return JSON.stringify(value);
      } catch {
        return String(value);
      }
    }
    return value;
  };

  const filteredEmployees = useMemo(() => employees.filter((employee) => {
    if (!isInHouseEmployeeType(employee)) return false;
    if (statusFilter !== 'All') {
      const matchesStatus = statusFilter === 'Active'
        ? isActiveEmployeeRow(employee)
        : String(employee.status || '').trim().toLowerCase() === statusFilter.toLowerCase();
      if (!matchesStatus) return false;
    }

    if (dojMonthFilter !== 'All' || dojYearFilter !== 'All') {
      const doj = parseDojParts(employee.date_of_joining);
      if (!doj) return false;
      if (dojMonthFilter !== 'All' && doj.month !== Number(dojMonthFilter)) return false;
      if (dojYearFilter !== 'All' && doj.year !== Number(dojYearFilter)) return false;
    }

    const st = searchTerm.trim().toLowerCase();
    const matchesSearch =
      !st ||
      String(employee.employee_id || '').toLowerCase().includes(st) ||
      String(employee.employee_code || '').toLowerCase().includes(st) ||
      String(employee.full_name || '').toLowerCase().includes(st) ||
      String(employee.designation || '').toLowerCase().includes(st) ||
      String(employee.department || '').toLowerCase().includes(st) ||
      String(employee.location || '').toLowerCase().includes(st) ||
      String(employee.personal_no || '').toLowerCase().includes(st) ||
      String(employee.email_id || '').toLowerCase().includes(st) ||
      String(employee.aadhar_no || '').toLowerCase().includes(st) ||
      String(employee.pan_card_no || '').toLowerCase().includes(st) ||
      String(employee.uan_no || '').toLowerCase().includes(st) ||
      String(employee.esic_no || '').toLowerCase().includes(st);

    const matchesDepartment = departmentFilter === 'All' || employee.department === departmentFilter;
    const matchesDesignation = designationFilter === 'All' || employee.designation === designationFilter;
    const matchesEmploymentType =
      employmentTypeFilter === 'All' ||
      normalizeEmploymentType(employee.employment_type || employee.employee_id) === employmentTypeFilter;

    return matchesSearch && matchesDepartment && matchesDesignation && matchesEmploymentType;
  }), [
    employees,
    searchTerm,
    dojMonthFilter,
    dojYearFilter,
    departmentFilter,
    designationFilter,
    employmentTypeFilter,
    statusFilter,
  ]);

  const sortedFilteredEmployees = useMemo(() => {
    const list = [...filteredEmployees];
    list.sort((a, b) => compareEmployeeSortField(a, b, sortField, sortDirection));
    return list;
  }, [filteredEmployees, sortField, sortDirection]);

  const handleExportExcel = () => {
    if (!filteredEmployees.length) {
      toast.warning('No employees to export for the current filters.');
      return;
    }

    setExportBusy(true);
    try {
      const sheetRows = sortedFilteredEmployees.map((emp) => {
        const out = {};
        for (const field of EMPLOYEE_EXPORT_FIELDS) {
          out[field] = exportCellValue(emp, field);
        }
        if (out.years_of_experience === '' || out.years_of_experience == null) {
          const total = computeTotalExperienceYears(emp.date_of_joining, emp.other_experience);
          if (total != null) out.years_of_experience = total;
        }
        return out;
      });

      const ws = XLSX.utils.json_to_sheet(sheetRows, { header: EMPLOYEE_EXPORT_FIELDS });
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Employee Master');
      const stamp = new Date().toISOString().slice(0, 10);
      XLSX.writeFile(wb, `ifspl-employee-master-${stamp}.xlsx`);
    } catch (e) {
      console.error('Export failed:', e);
      toast.error(e?.message || 'Failed to export Excel file.');
    } finally {
      setExportBusy(false);
    }
  };

  // Pagination
  const totalPages = Math.max(1, Math.ceil(sortedFilteredEmployees.length / itemsPerPage));
  const startIndex = (currentPage - 1) * itemsPerPage;
  const endIndex = startIndex + itemsPerPage;
  const currentEmployees = sortedFilteredEmployees.slice(startIndex, endIndex);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  return (
    <div
      className={
        embedded
          ? "h-[calc(100vh-14rem)] min-h-[480px] w-full overflow-hidden overflow-x-hidden bg-gray-50 rounded-lg border border-gray-200"
          : "h-[calc(100vh-7rem)] w-full overflow-hidden overflow-x-hidden bg-gray-50"
      }
    >
      <div className={`p-4 md:p-6 h-full w-full flex flex-col gap-4 ${embedded ? "" : "max-w-[1600px] mx-auto"}`}>
      {/* Header */}
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_auto] gap-4 items-start shrink-0 min-w-0">
        <div className="min-w-0">
          <h1 className={`font-bold text-gray-900 ${embedded ? "text-lg" : "text-2xl"}`}>
            {embedded ? "Employee Master" : "IFSPL In-house Employee Master"}
          </h1>
          <p className="text-sm text-gray-600 mt-1">
            This screen is only for in-house employee records. Use All Employees when you need the combined in-house and site directory view.
          </p>
        </div>
        <div className="flex flex-col sm:flex-row sm:flex-wrap xl:justify-end items-stretch sm:items-center gap-2 w-full xl:w-auto">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={openAddForm}
              className="h-10 bg-blue-600 text-white px-4 rounded-lg hover:bg-blue-700 flex items-center justify-center gap-2 whitespace-nowrap text-sm"
            >
              <Plus className="h-4 w-4" />
              <span>Add Employee</span>
            </button>
            <button
              type="button"
              onClick={() => setShowImportMenu(true)}
              disabled={importBusy || importConfirmBusy}
              className="h-10 bg-indigo-600 text-white px-4 rounded-lg hover:bg-indigo-700 disabled:opacity-60 flex items-center justify-center gap-2 whitespace-nowrap text-sm"
              title="Import Employee Master Excel"
            >
              <Upload className="h-4 w-4" />
              <span>{importBusy ? 'Reading…' : 'Import'}</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.xls,.csv"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) {
                  setShowImportMenu(false);
                  handleImportExcel(f);
                }
              }}
            />
            <button
              type="button"
              onClick={handleExportExcel}
              disabled={exportBusy || !sortedFilteredEmployees.length}
              className="h-10 bg-green-600 text-white px-4 rounded-lg hover:bg-green-700 disabled:opacity-60 flex items-center justify-center gap-2 whitespace-nowrap text-sm"
            >
              <Download className="h-4 w-4" />
              <span>{exportBusy ? 'Exporting…' : 'Export Excel'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white rounded-lg border border-gray-200 overflow-hidden w-full min-w-0 shrink-0">
        <div className="px-4 py-3 border-b border-gray-100">
          <p className="text-sm font-semibold text-gray-900">Filters</p>
        </div>
        <div className="p-3 sm:p-4">
          <div className="flex flex-wrap items-center gap-2 lg:flex-nowrap lg:min-w-0">
            <div className="relative w-full min-w-0 basis-full sm:basis-auto sm:w-[13.5rem] sm:flex-none lg:w-[12.5rem]">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 h-3.5 w-3.5 pointer-events-none" />
              <input
                type="text"
                placeholder="Search…"
                value={searchTerm}
                onChange={(e) => {
                  setSearchTerm(e.target.value);
                  setCurrentPage(1);
                }}
                className={`${filterInputClass} w-full pl-8`}
                aria-label="Search employees"
              />
            </div>
            <select
              value={employmentTypeFilter}
              onChange={(e) => {
                setEmploymentTypeFilter(e.target.value);
                setCurrentPage(1);
              }}
              className={`${filterSelectClass} w-full sm:w-[8.75rem]`}
              aria-label="Employment type"
            >
              <option value="All">All types</option>
              {EMPLOYMENT_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
            <select
              value={departmentFilter}
              onChange={(e) => {
                setDepartmentFilter(e.target.value);
                setCurrentPage(1);
              }}
              className={`${filterSelectClass} w-full sm:w-[8.5rem]`}
              aria-label="Department"
            >
              <option value="All">All depts</option>
              {departmentsFromData.map((dept) => (
                <option key={dept} value={dept}>{dept}</option>
              ))}
            </select>
            <select
              value={designationFilter}
              onChange={(e) => {
                setDesignationFilter(e.target.value);
                setCurrentPage(1);
              }}
              className={`${filterSelectClass} w-full sm:w-[8.5rem]`}
              aria-label="Designation"
            >
              <option value="All">All roles</option>
              {designationsFromData.map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setCurrentPage(1);
              }}
              className={`${filterSelectClass} w-full sm:w-[7.75rem]`}
              aria-label="Status"
            >
              <option value="All">All ({statusCounts.all})</option>
              {statusesFromData.map((s) => (
                <option key={s} value={s}>{s} ({statusCounts[s.toLowerCase()] || 0})</option>
              ))}
            </select>

            {/* Compact DOJ month/year group — same row height as sibling filters */}
            <div
              className="inline-flex h-10 w-full min-w-0 flex-none items-stretch overflow-hidden rounded-lg border border-gray-300 bg-white sm:w-auto"
              role="group"
              aria-label="Date of joining"
            >
              <span className="inline-flex shrink-0 items-center border-r border-gray-200 bg-gray-50 px-2.5 text-xs font-semibold text-gray-600">
                DOJ
              </span>
              <label className="inline-flex min-w-0 flex-1 items-center gap-1 border-r border-gray-200 px-1.5 sm:flex-none">
                <span className="shrink-0 text-xs font-medium text-gray-500">Month</span>
                <select
                  value={dojMonthFilter}
                  onChange={(e) => {
                    setDojMonthFilter(e.target.value);
                    setCurrentPage(1);
                  }}
                  className="h-full min-w-[5.25rem] max-w-[7rem] flex-1 border-0 bg-transparent py-0 pl-0 pr-5 text-sm text-gray-900 focus:outline-none focus:ring-0 sm:flex-none"
                  aria-label="Date of joining month"
                >
                  {DOJ_MONTH_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </label>
              <label className="inline-flex min-w-0 flex-1 items-center gap-1 px-1.5 sm:flex-none">
                <span className="shrink-0 text-xs font-medium text-gray-500">Year</span>
                <select
                  value={dojYearFilter}
                  onChange={(e) => {
                    setDojYearFilter(e.target.value);
                    setCurrentPage(1);
                  }}
                  className="h-full min-w-[4rem] max-w-[5.25rem] flex-1 border-0 bg-transparent py-0 pl-0 pr-5 text-sm text-gray-900 focus:outline-none focus:ring-0 sm:flex-none"
                  aria-label="Date of joining year"
                >
                  <option value="All">Any</option>
                  {dojYearsFromData.map((year) => (
                    <option key={year} value={String(year)}>{year}</option>
                  ))}
                </select>
              </label>
            </div>

            <button
              type="button"
              onClick={() => {
                setSearchTerm('');
                setDojMonthFilter('All');
                setDojYearFilter('All');
                setDepartmentFilter('All');
                setDesignationFilter('All');
                setEmploymentTypeFilter('All');
                setStatusFilter('Active');
                setCurrentPage(1);
              }}
              className="h-10 w-full sm:w-auto flex-none bg-gray-600 text-white px-3 rounded-lg hover:bg-gray-700 flex items-center justify-center gap-2 text-sm"
            >
              <Filter className="h-4 w-4" />
              <span>Reset</span>
            </button>
          </div>
        </div>
      </div>

      {/* Employee Database (section scroller; header + pagination fixed) */}
      <div className="bg-white rounded-lg border border-gray-200 overflow-hidden w-full min-w-0 flex flex-col flex-1 min-h-0">
        <div className="px-4 sm:px-6 py-3 border-b border-gray-200 flex flex-wrap justify-between items-center gap-3 shrink-0">
          <h3 className="text-lg font-semibold text-gray-900">
            Employees ({sortedFilteredEmployees.length})
          </h3>
          <div className="flex flex-wrap items-center justify-end gap-3">
            <button
              type="button"
              onClick={() => setShowAllTableColumns((v) => !v)}
              className="text-xs font-medium text-accent hover:underline"
            >
              {showAllTableColumns ? "Show summary columns" : "Show all columns"}
            </button>
            <span className="text-sm text-gray-500 whitespace-nowrap">
              Showing {sortedFilteredEmployees.length ? startIndex + 1 : 0}–{Math.min(endIndex, sortedFilteredEmployees.length)} of {sortedFilteredEmployees.length}
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setCurrentPage(Math.max(1, currentPage - 1))}
                disabled={currentPage === 1}
                className="h-8 px-3 text-sm border border-gray-300 rounded-lg disabled:opacity-50"
              >
                Previous
              </button>
              <span className="px-2 text-sm text-gray-600 whitespace-nowrap">
                Page {currentPage} of {totalPages}
              </span>
              <button
                onClick={() => {
                  setCurrentPage(Math.min(totalPages, currentPage + 1));
                  tableScrollRef.current?.scrollTo({ top: 0, left: 0 });
                }}
                disabled={currentPage === totalPages}
                className="h-8 px-3 text-sm border border-gray-300 rounded-lg disabled:opacity-50"
              >
                Next
              </button>
            </div>
          </div>
        </div>

        {/* Table scroller (vertical + horizontal) — only this section scrolls */}
        <div ref={tableScrollRef} className="flex-1 min-h-0 overflow-auto">
          <div className="w-max min-w-full">
            <table className="min-w-full divide-y divide-gray-200 border border-gray-200">
              <thead className="bg-gray-50 sticky top-0 z-10">
              <tr>
                <th className={thCenter}>Sr No</th>
                <ListTh field="employee_id" center />
                <ListTh field="employment_type" />
                <ListTh field="employee_code" center />
                <ListTh field="full_name" />
                <ListTh field="age" center />
                <ListTh field="date_of_joining" center />
                <ListTh field="designation" />
                <ListTh field="department" />
                <ListTh field="gender" />
                <ListTh field="location" />
                <ListTh field="date_of_birth" center />
                <ListTh field="date_of_anniversary" center />
                <ListTh field="blood_group" center />
                <ListTh field="aadhar_no" />
                <ListTh field="pan_card_no" />
                <ListTh field="religion" />
                <ListTh field="father_name" />
                <ListTh field="mother_name" />
                <ListTh field="spouse_name" />
                <ListTh field="son_details" />
                <ListTh field="daughter_details" />
                <ListTh field="address" />
                <ListTh field="full_address" />
                <ListTh field="personal_no" />
                <ListTh field="emergency_no" />
                <ListTh field="identification_mark" />
                <ListTh field="educational_qualification" />
                <ListTh field="other_experience" center />
                <ListTh field="ifspl_experience" center />
                <ListTh field="years_of_experience" center />
                <ListTh field="date_of_leaving" center />
                <ListTh field="status" center />
                <th className={thCenter}>Actions</th>
              </tr>
              </thead>
            <tbody className="bg-white divide-y divide-gray-200">
              {currentEmployees.map((employee, idx) => {
                const ifsplExp = computeIfsplExperienceYears(employee.date_of_joining);
                const totalExp = computeTotalExperienceYears(employee.date_of_joining, employee.other_experience);
                const age = computeAgeFromDob(employee.date_of_birth);
                const rowNo = startIndex + idx + 1;
                const customFormula = formulaProfileIds.has(String(employee.id));
                return (
                  <tr
                    key={employee.id}
                    className={`${customFormula ? "bg-emerald-50 hover:bg-emerald-100" : "hover:bg-gray-50"} cursor-pointer`}
                    onClick={() => openEmployeeProfile(employee)}
                  >
                    <td className={tdCenter} title={String(employee.id)}>{rowNo}</td>
                    <ListTd field="employee_id" title={employee.employee_id || ''} center>
                      {employee.employee_id || '–'}
                    </ListTd>
                    <ListTd field="employment_type" title={employmentTypeLabel(employee.employment_type || employee.employee_id)}>
                      {employmentTypeLabel(employee.employment_type || employee.employee_id)}
                    </ListTd>
                    <ListTd field="employee_code" title={employee.employee_code || ''} center>
                      {employee.employee_code || '–'}
                    </ListTd>
                    <ListTd field="full_name" title={employee.full_name || ''}>
                      <span className="inline-flex items-center gap-2">
                        <span>{employee.full_name || '–'}</span>
                        {customFormula ? (
                          <span className="inline-flex items-center rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                            Custom formula
                          </span>
                        ) : null}
                      </span>
                    </ListTd>
                    <ListTd field="age" title={age != null ? String(age) : ''} center>
                      {age != null ? age : '–'}
                    </ListTd>
                    <ListTd field="date_of_joining" className={tdDate}>
                      {formatDateDdMmYyyy(employee.date_of_joining)}
                    </ListTd>
                    <ListTd field="designation" title={employee.designation || ''}>{employee.designation || '–'}</ListTd>
                    <ListTd field="department" title={employee.department || ''}>{employee.department || '–'}</ListTd>
                    <ListTd field="gender" title={employee.gender || ''}>{employee.gender || '–'}</ListTd>
                    <ListTd field="location" title={employee.location || ''}>{employee.location || '–'}</ListTd>
                    <ListTd field="date_of_birth" className={tdDate}>{formatDateDdMmYyyy(employee.date_of_birth)}</ListTd>
                    <ListTd field="date_of_anniversary" className={tdDate}>{formatDateDdMmYyyy(employee.date_of_anniversary)}</ListTd>
                    <ListTd field="blood_group" title={employee.blood_group || ''} center>{employee.blood_group || '–'}</ListTd>
                    <ListTd field="aadhar_no">{employee.aadhar_no || '–'}</ListTd>
                    <ListTd field="pan_card_no">{employee.pan_card_no || '–'}</ListTd>
                    <ListTd field="religion" title={employee.religion || ''}>{employee.religion || '–'}</ListTd>
                    <ListTd field="father_name" title={employee.father_name || ''}>{employee.father_name || '–'}</ListTd>
                    <ListTd field="mother_name" title={employee.mother_name || ''}>{employee.mother_name || '–'}</ListTd>
                    <ListTd field="spouse_name" title={employee.spouse_name || ''}>{employee.spouse_name || '–'}</ListTd>
                    <ListTd field="son_details" title={employee.son_details || ''}>{employee.son_details || '–'}</ListTd>
                    <ListTd field="daughter_details" title={employee.daughter_details || ''}>{employee.daughter_details || '–'}</ListTd>
                    <ListTd field="address" title={employee.address || ''}>{employee.address || '–'}</ListTd>
                    <ListTd field="full_address" title={employee.full_address || ''}>{employee.full_address || '–'}</ListTd>
                    <ListTd field="personal_no">{employee.personal_no || '–'}</ListTd>
                    <ListTd field="emergency_no">{employee.emergency_no || '–'}</ListTd>
                    <ListTd field="identification_mark" title={employee.identification_mark || ''}>{employee.identification_mark || '–'}</ListTd>
                    <ListTd field="educational_qualification" title={employee.educational_qualification || ''}>{employee.educational_qualification || '–'}</ListTd>
                    <ListTd field="other_experience" center>{employee.other_experience != null ? employee.other_experience : '–'}</ListTd>
                    <ListTd field="ifspl_experience" center>{ifsplExp != null ? ifsplExp : '–'}</ListTd>
                    <ListTd field="years_of_experience" title="Previous experience + IFSPL experience" center>
                      {totalExp != null ? totalExp : '–'}
                    </ListTd>
                    <ListTd field="date_of_leaving" className={tdDate}>{formatDateDdMmYyyy(employee.date_of_leaving)}</ListTd>
                    {showCol('status') ? (
                    <td className="px-3 py-2 whitespace-nowrap text-center align-middle">
                      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium ${getStatusColor(employee.status)}`}>
                        {getStatusIcon(employee.status)}
                        <span className="ml-1">{employee.status}</span>
                      </span>
                    </td>
                    ) : null}
                    <td className="px-3 py-2 whitespace-nowrap text-sm font-medium text-center align-middle" onClick={(e) => e.stopPropagation()}>
                      <div className="inline-flex items-center justify-center gap-2">
                        <button type="button" onClick={() => handleEdit(employee)} className="text-blue-600 hover:text-blue-900" title="Open profile">
                          <Edit className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setHistoryEmployee(employee)}
                          className="text-slate-600 hover:text-slate-900"
                          title="Change history"
                          aria-label={`Change history for ${employee.full_name || employee.employee_code || 'employee'}`}
                        >
                          <History className="h-4 w-4" />
                        </button>
                        {isOnboardingStatus(employee.status) ? (
                          employee.status === 'Onboarding' ? (
                            <button
                              type="button"
                              onClick={() => navigate(`/app/admin/employee/onboarding?employee=${employee.id}`)}
                              className="text-amber-700 hover:text-amber-900"
                              title="Open in Onboarding"
                              aria-label={`Open ${employee.full_name || 'employee'} in Onboarding`}
                            >
                              <UserPlus className="h-4 w-4" />
                            </button>
                          ) : null
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleStatusChange(employee.id, employee.status === 'Active' ? 'Inactive' : 'Active', 'Status changed')}
                            className={employee.status === 'Active' ? 'text-red-600 hover:text-red-900' : 'text-green-600 hover:text-green-900'}
                            title={employee.status === 'Active' ? 'Deactivate' : 'Activate'}
                          >
                            {employee.status === 'Active' ? <XCircle className="h-4 w-4" /> : <CheckCircle className="h-4 w-4" />}
                          </button>
                        )}
                        <button type="button" onClick={() => handleDelete(employee.id)} className="text-red-600 hover:text-red-900" title="Delete">
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
            </table>
          </div>

          {filteredEmployees.length === 0 && (
            <div className="text-center py-12 text-gray-500">
              <Users className="h-12 w-12 mx-auto mb-4 text-gray-300" />
              <p>No employees found</p>
            </div>
          )}
        </div>
      </div>

      <EmployeeMasterHistoryDrawer
        open={Boolean(historyEmployee)}
        employee={historyEmployee}
        onClose={() => setHistoryEmployee(null)}
      />

      <Modal
        open={showImportMenu}
        onClose={() => {
          if (!importBusy) setShowImportMenu(false);
        }}
        title="Import employees"
        widthClass="max-w-sm"
        footer={
          <div className="flex justify-end">
            <button
              type="button"
              className="h-9 px-3 rounded-lg border border-gray-300 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
              onClick={() => setShowImportMenu(false)}
              disabled={importBusy}
            >
              Cancel
            </button>
          </div>
        }
      >
        <div className="space-y-3">
          <p className="text-xs text-gray-500">
            Sample sheet matches Export Excel columns. Employee code is required. Age and experience totals are calculated — leave those blank or keep exported values.
          </p>
          <button
            type="button"
            onClick={() => downloadEmployeeMasterSampleSheet()}
            className="w-full h-10 bg-white text-gray-800 border border-gray-300 px-4 rounded-lg hover:bg-gray-50 flex items-center justify-center gap-2 text-sm"
          >
            <FileDown className="h-4 w-4" />
            Download sample sheet
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={importBusy || importConfirmBusy}
            className="w-full h-10 bg-indigo-600 text-white px-4 rounded-lg hover:bg-indigo-700 disabled:opacity-60 flex items-center justify-center gap-2 text-sm"
          >
            <Upload className="h-4 w-4" />
            {importBusy ? 'Reading…' : 'Import file'}
          </button>
        </div>
      </Modal>

      <EmployeeMasterImportModal
        open={Boolean(importPreview)}
        preview={importPreview}
        busy={importConfirmBusy}
        onClose={() => {
          if (!importConfirmBusy) setImportPreview(null);
        }}
        onConfirm={applyEmployeeMasterImportConfirm}
      />

      {/* Add Employee modal — edit opens the employee profile page */}
      {showForm && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-3">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="add-employee-title"
            className="bg-white rounded-lg shadow-xl max-w-6xl w-full max-h-[92vh] flex flex-col overflow-hidden"
          >
            <div className="px-4 py-3 border-b border-gray-200 bg-white flex items-center justify-between gap-3 shrink-0">
              <h2 id="add-employee-title" className="text-lg font-semibold text-gray-900">Add New Employee</h2>
              <button
                type="button"
                onClick={() => {
                  setShowForm(false);
                  setEditingEmployee(null);
                }}
                aria-label="Close"
                title="Close"
                className="h-8 w-8 inline-flex items-center justify-center rounded-md text-gray-500 hover:bg-gray-100 hover:text-gray-900"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 flex-1 min-h-0 overflow-y-auto [scrollbar-gutter:stable] [scrollbar-width:auto] [scrollbar-color:#9ca3af_#f3f4f6] [&::-webkit-scrollbar]:w-3.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:border-[3px] [&::-webkit-scrollbar-thumb]:border-solid [&::-webkit-scrollbar-thumb]:border-gray-100 [&::-webkit-scrollbar-thumb]:bg-gray-400 hover:[&::-webkit-scrollbar-thumb]:bg-gray-500 [&::-webkit-scrollbar-track]:bg-gray-100">
              <EmployeeMasterPersonalForm
                employee={null}
                employees={employees}
                variant="modal"
                onCancel={() => {
                  setShowForm(false);
                  setEditingEmployee(null);
                }}
                onSaved={async () => {
                  setShowForm(false);
                  setEditingEmployee(null);
                  await fetchEmployees();
                }}
              />
            </div>
          </div>
        </div>
      )}
      </div>
    </div>
  );
};

export default IfspEmployeeMaster;
