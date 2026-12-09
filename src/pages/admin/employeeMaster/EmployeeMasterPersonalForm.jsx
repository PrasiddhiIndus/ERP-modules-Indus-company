import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Lock } from 'lucide-react';
import { supabase } from '../../../lib/supabase';
import {
  EMPLOYMENT_TYPE_OPTIONS,
  nextEmployeeSystemId,
  normalizeEmploymentType,
  inferEmploymentTypeFromEmployeeId,
  resolveEmployeeIdOnTypeChange,
  resolveEmployeeIdForSave,
  validateEmployeeIdentifiers,
  computeIfsplExperienceYears,
  computeTotalExperienceYears,
  isOnboardingStatus,
} from '../../../utils/employeeMasterReminders';
import {
  isActiveEmployeeRow,
  suggestNextHierarchySortOrder,
  validateEmployeeHierarchy,
} from '../../../lib/employeeHierarchy';
import { EMPLOYEE_MASTER_BASE_DEPARTMENTS } from '../../../lib/employeeMasterDepartments';
import { MASKED_SECRET, salaryFiguresHidden } from '../../adminOperations/salaryAdmin/salaryPrivacy';
import EmployeePayrollTagsSection from '../../adminOperations/salaryAdmin/mis/EmployeePayrollTagsSection';
import { ManagerSearchSelect } from '../../../components/employee/ManagerSearchSelect';
import FormDateInput from '../../../components/FormDateInput';
import {
  EMPLOYEE_MASTER_DESIGNATIONS,
  EMPLOYEE_MASTER_GENDERS,
  BLOOD_GROUPS,
  RELIGIONS,
  MARITAL_STATUSES,
  STATUS_OPTIONS,
  emptyEmployeeMasterForm,
  employeeToFormData,
  buildEmployeeMasterPayload,
} from './employeeMasterFormShared';
import { syncScopeDraftBankFromMaster } from '../../adminOperations/salaryAdmin/salaryMonthProcessing';
import {
  lookupPfEsicByEmpCode,
  normalizeEsicForStorage,
  normalizeUanForStorage,
} from '../../../lib/employeeStatutoryIds';
import { toast } from '../../../lib/toast';
import {
  DEFAULT_ATTENDANCE_FLAGS,
  attendanceFlagsChanged,
  fetchEmployeeAttendanceFlags,
  saveEmployeeAttendanceFlags,
} from '../../../lib/employeeAttendanceFlags';

const ATTENDANCE_FLAG_FIELDS = [
  {
    key: 'sunday_off',
    label: 'Sunday off',
    help: 'Untick for staff who work Sundays: no WO is filled in and Sunday is a normal working day.',
  },
  {
    key: 'third_saturday_off',
    label: '3rd Saturday off',
    help: 'Untick for staff who work the 3rd Saturday: no WO is filled in and it is a normal working day.',
  },
  {
    key: 'earns_co',
    label: 'Earns C/O',
    help: 'Untick to stop C/O on every day, including holidays and days marked WO.',
  },
  {
    key: 'co_expires',
    label: 'C/O expires',
    help: 'Ticked: C/O expires 2 months after the day it was earned. Untick so C/O never expires, including unused C/O already earned.',
  },
  {
    key: 'has_holidays',
    label: 'Has NH/PH',
    help: 'Untick so national / public holidays do not apply; a punch that day counts as a normal working day.',
  },
];

const BANK_FIELD_KEYS = ['uan_no', 'esic_no', 'bank_name', 'bank_account_no', 'ifsc_code'];

function uniqueDepartmentsFromEmployees(employees) {
  const seen = new Map();
  (employees || []).forEach((row) => {
    const value = String(row?.department || '').trim();
    if (!value || value.toLowerCase() === 'other') return;
    const key = value.toLowerCase();
    if (!seen.has(key)) seen.set(key, value);
  });
  return Array.from(seen.values()).sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: 'base' }),
  );
}

function departmentSelectOptions(employees) {
  const seen = new Map();
  [...uniqueDepartmentsFromEmployees(employees), ...EMPLOYEE_MASTER_BASE_DEPARTMENTS].forEach((value) => {
    const trimmed = String(value || '').trim();
    if (!trimmed || trimmed === 'Other') return;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) seen.set(key, trimmed);
  });
  const options = Array.from(seen.values()).sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: 'base' }),
  );
  options.push('Other');
  return options;
}

function initFormData(employee, employees) {
  const departments = departmentSelectOptions(employees);
  if (employee) return employeeToFormData(employee, departments);
  const employment_type = 'permanent';
  return {
    ...emptyEmployeeMasterForm(),
    employment_type,
    employee_id: nextEmployeeSystemId(employees, employment_type),
  };
}

/**
 * Shared Employee Master personal details form.
 * @param {{
 *   employee?: object | null,
 *   employees?: object[],
 *   variant?: 'modal' | 'page',
 *   onCancel?: () => void,
 *   onSaved?: (savedEmployeeOrNull: object | null) => void,
 *   showCancel?: boolean,
 * }} props
 */
export default function EmployeeMasterPersonalForm({
  employee = null,
  employees = [],
  variant = 'modal',
  onCancel,
  onSaved,
  showCancel = true,
}) {
  const [formData, setFormData] = useState(() => initFormData(employee, employees));
  const [saving, setSaving] = useState(false);
  const [identityEditing, setIdentityEditing] = useState(() => !employee?.id);
  /** Bank / UAN / ESIC stay locked until Edit — same rule as code and name. */
  const [accountEditing, setAccountEditing] = useState(() => !employee?.id);
  const bankDirtyRef = useRef({});
  const [attendanceFlags, setAttendanceFlags] = useState(DEFAULT_ATTENDANCE_FLAGS);
  const [savedAttendanceFlags, setSavedAttendanceFlags] = useState(DEFAULT_ATTENDANCE_FLAGS);
  const [attendanceFlagsStatus, setAttendanceFlagsStatus] = useState(employee ? 'loading' : 'ready');

  useEffect(() => {
    let cancelled = false;
    const code = String(employee?.employee_code || '').trim();
    if (!code) {
      setAttendanceFlags(DEFAULT_ATTENDANCE_FLAGS);
      setSavedAttendanceFlags(DEFAULT_ATTENDANCE_FLAGS);
      setAttendanceFlagsStatus('ready');
      return undefined;
    }
    setAttendanceFlagsStatus('loading');
    void fetchEmployeeAttendanceFlags(supabase, code).then((flags) => {
      if (cancelled) return;
      if (!flags) {
        setAttendanceFlagsStatus('unavailable');
        return;
      }
      setAttendanceFlags(flags);
      setSavedAttendanceFlags(flags);
      setAttendanceFlagsStatus('ready');
    });
    return () => {
      cancelled = true;
    };
  }, [employee?.id, employee?.employee_code]);

  /** After the employee row is saved; a failure here keeps the employee saved and says so. */
  const saveAttendanceFlagsFor = async (employeeCode) => {
    if (attendanceFlagsStatus !== 'ready') return;
    if (!attendanceFlagsChanged(savedAttendanceFlags, attendanceFlags)) return;
    try {
      const next = await saveEmployeeAttendanceFlags(
        supabase,
        employeeCode,
        savedAttendanceFlags,
        attendanceFlags,
      );
      setAttendanceFlags(next);
      setSavedAttendanceFlags(next);
    } catch (err) {
      toast.warning(`Employee saved, but attendance settings were not: ${err.message}`);
    }
  };

  useEffect(() => {
    setIdentityEditing(!employee?.id);
    setAccountEditing(!employee?.id);
  }, [employee?.id]);

  useEffect(() => {
    setFormData(initFormData(employee, employees));
    bankDirtyRef.current = {};
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    employee?.id,
    employee?.updated_at,
    employee?.uan_no,
    employee?.esic_no,
    employee?.bank_account_no,
    employee?.ifsc_code,
    employee?.bank_name,
  ]);

  // Always re-pull bank fields from DB when opening a profile (after Excel import).
  // If UAN/ESIC are blank, fill from Nov 2026 PF/ESIC master by Emp Code.
  useEffect(() => {
    let cancelled = false;
    async function pullBankFromDb() {
      if (!employee?.id) return;
      const { data, error } = await supabase
        .from('admin_ifsp_employee_master')
        .select('uan_no, esic_no, bank_name, bank_account_no, ifsc_code, employee_code')
        .eq('id', employee.id)
        .maybeSingle();
      if (cancelled || error || !data) return;
      const seeded = lookupPfEsicByEmpCode(
        data.employee_code || employee.employee_code || formData.employee_code || ''
      );
      const uan =
        normalizeUanForStorage(data.uan_no) ||
        seeded?.uan_no ||
        '';
      const esic =
        (data.esic_no && String(data.esic_no).trim()) ||
        seeded?.esic_no ||
        '';
      setFormData((prev) => ({
        ...prev,
        uan_no: uan,
        esic_no: normalizeEsicForStorage(esic) || esic || '',
        bank_name: data.bank_name || '',
        bank_account_no: data.bank_account_no || '',
        ifsc_code: data.ifsc_code || '',
      }));
      // Seeded fill counts as loaded values so Save can persist them without wipe-guard.
      if (!String(data.uan_no || '').trim() && uan) bankDirtyRef.current.uan_no = true;
      if (!String(data.esic_no || '').trim() && esic) bankDirtyRef.current.esic_no = true;
    }
    void pullBankFromDb();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employee?.id]);

  const setBankField = (key, value) => {
    bankDirtyRef.current[key] = true;
    setFormData((prev) => ({ ...prev, [key]: value }));
  };

  const managerCandidates = useMemo(() => {
    const excludeId = employee?.id;
    return (employees || [])
      .filter((row) => isActiveEmployeeRow(row))
      .filter((row) => !excludeId || row.id !== excludeId)
      .sort((a, b) =>
        String(a.full_name || '').localeCompare(String(b.full_name || ''), undefined, {
          sensitivity: 'base',
        }),
      );
  }, [employees, employee?.id]);

  const departments = useMemo(() => departmentSelectOptions(employees), [employees]);

  const designations = EMPLOYEE_MASTER_DESIGNATIONS;
  const genders = EMPLOYEE_MASTER_GENDERS;
  const bloodGroups = BLOOD_GROUPS;
  const religions = RELIGIONS;
  const maritalStatuses = MARITAL_STATUSES;
  // Recruitment moves an onboarding record on, so its status is shown but not editable here.
  const onboarding = isOnboardingStatus(employee?.status);
  const statusOptions = onboarding ? [employee.status] : STATUS_OPTIONS;

  const formIfsplExperiencePreview = computeIfsplExperienceYears(formData.date_of_joining);
  const formTotalExperiencePreview = computeTotalExperienceYears(
    formData.date_of_joining,
    formData.other_experience,
  );

  const handleEmploymentTypeChange = (type) => {
    const normalized = normalizeEmploymentType(type);
    if (employee) {
      const originalType = normalizeEmploymentType(
        employee.employment_type || inferEmploymentTypeFromEmployeeId(employee.employee_id),
      );
      if (normalized === originalType) {
        setFormData((prev) => ({
          ...prev,
          employment_type: normalized,
          employee_id: employee.employee_id || '',
        }));
        return;
      }
      const resolved = resolveEmployeeIdOnTypeChange(employees, employee, normalized);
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

  const handleCancel = () => {
    if (typeof onCancel === 'function') onCancel();
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (formData.designation === 'Other' && !String(formData.designation_other || '').trim()) {
      toast.warning('Enter a designation when Other is selected.');
      return;
    }
    if (formData.department === 'Other' && !String(formData.department_other || '').trim()) {
      toast.warning('Enter a department when Other is selected.');
      return;
    }
    if (formData.status === 'Inactive' && !String(formData.date_of_leaving || '').trim()) {
      toast.warning('Date of Leaving is required for Inactive status.');
      return;
    }
    try {
      setSaving(true);
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) {
        toast.warning('Session expired. Please log in again.');
        return;
      }
      const userEmail = user.email || '';
      const excludeDbId = employee?.id ?? null;
      const identityLocked = Boolean(employee?.id) && !identityEditing;
      const accountLocked = Boolean(employee?.id) && !accountEditing;
      let saveForm = identityLocked
        ? {
            ...formData,
            employee_id: employee.employee_id || '',
            employee_code: employee.employee_code || '',
            full_name: employee.full_name || '',
          }
        : formData;
      if (accountLocked) {
        saveForm = {
          ...saveForm,
          uan_no: employee.uan_no || '',
          esic_no: employee.esic_no || '',
          bank_name: employee.bank_name || '',
          bank_account_no: employee.bank_account_no || '',
          ifsc_code: employee.ifsc_code || '',
        };
      }

      const hierarchyCheck = validateEmployeeHierarchy(employees, {
        employee_code: saveForm.employee_code,
        employee_id: saveForm.employee_id,
        l1_manager_code: saveForm.l1_manager_code,
        l2_manager_code: saveForm.l2_manager_code,
        hierarchy_sort_order: saveForm.hierarchy_sort_order,
      });
      if (!hierarchyCheck.ok) {
        toast.warning(hierarchyCheck.message);
        return;
      }

      if (employee) {
        const employment_type = normalizeEmploymentType(formData.employment_type);
        const employee_id = resolveEmployeeIdForSave(
          employees,
          employment_type,
          saveForm.employee_id,
          excludeDbId,
        );
        const idCheck = validateEmployeeIdentifiers(employees, {
          employee_id,
          employee_code: saveForm.employee_code,
          excludeDbId,
        });
        if (!idCheck.ok) {
          toast.warning(idCheck.message);
          return;
        }

        const payload = {
          ...buildEmployeeMasterPayload(saveForm, userEmail),
          employment_type,
          employee_id,
          ...hierarchyCheck.fields,
        };
        // Creation audit stamps are immutable — never send on update.
        delete payload.created_by;
        delete payload.created_at;
        // Never wipe existing bank fields with blanks unless the user edited that field
        for (const key of BANK_FIELD_KEYS) {
          const formVal = String(formData[key] ?? '').trim();
          const prevVal = String(employee[key] ?? '').trim();
          if (!formVal && prevVal && !bankDirtyRef.current[key]) {
            payload[key] = employee[key];
          }
        }
        const { data: updatedRow, error } = await supabase
          .from('admin_ifsp_employee_master')
          .update(payload)
          .eq('id', employee.id)
          .select()
          .single();

        if (error) {
          if (error.code === '23505') {
            throw new Error(
              'That employee ID or code is already in use. Change the employee code or switch employment type again.',
            );
          }
          throw error;
        }
        try {
          const { syncEmployeeHierarchyToIndusOne } = await import('../../../lib/employeeHierarchySync');
          await syncEmployeeHierarchyToIndusOne(supabase, {
            employeeCode: saveForm.employee_code,
            l1ManagerCode: hierarchyCheck.fields.l1_manager_code,
            l2ManagerCode: hierarchyCheck.fields.l2_manager_code,
          });
        } catch (syncErr) {
          console.warn('[hierarchy-sync] Indus One sync after employee update:', syncErr?.message || syncErr);
        }
        const saved = updatedRow || { ...employee, ...payload };
        setIdentityEditing(false);
        setAccountEditing(false);
        await saveAttendanceFlagsFor(saved.employee_code || saveForm.employee_code);
        syncScopeDraftBankFromMaster(saved.id || employee.id, {
          account_no: saved.bank_account_no,
          ifsc: saved.ifsc_code,
          uan_no: saved.uan_no,
          esic_no: saved.esic_no,
        });
        toast.success('Employee updated.');
        if (typeof onSaved === 'function') {
          onSaved(saved);
        }
      } else {
        const employment_type = normalizeEmploymentType(formData.employment_type);
        const employee_id = resolveEmployeeIdForSave(
          employees,
          employment_type,
          saveForm.employee_id,
        );
        const idCheck = validateEmployeeIdentifiers(employees, {
          employee_id,
          employee_code: saveForm.employee_code,
        });
        if (!idCheck.ok) {
          toast.warning(idCheck.message);
          return;
        }

        const payload = {
          ...buildEmployeeMasterPayload(saveForm, userEmail),
          employment_type,
          employee_id,
          ...hierarchyCheck.fields,
        };
        const { data: insertedRow, error } = await supabase
          .from('admin_ifsp_employee_master')
          .insert({
            ...payload,
            created_by: userEmail,
          })
          .select()
          .single();

        if (error) {
          if (error.code === '23505') {
            throw new Error(
              'That employee ID or code is already in use. Please save again to get the next available ID.',
            );
          }
          throw error;
        }
        try {
          const { syncEmployeeHierarchyToIndusOne } = await import('../../../lib/employeeHierarchySync');
          await syncEmployeeHierarchyToIndusOne(supabase, {
            employeeCode: saveForm.employee_code,
            l1ManagerCode: hierarchyCheck.fields.l1_manager_code,
            l2ManagerCode: hierarchyCheck.fields.l2_manager_code,
          });
        } catch (syncErr) {
          console.warn('[hierarchy-sync] Indus One sync after employee create:', syncErr?.message || syncErr);
        }
        await saveAttendanceFlagsFor(insertedRow?.employee_code || saveForm.employee_code);
        toast.success('Employee added.');
        if (insertedRow?.id) {
          syncScopeDraftBankFromMaster(insertedRow.id, {
            account_no: insertedRow.bank_account_no,
            ifsc: insertedRow.ifsc_code,
            uan_no: insertedRow.uan_no,
            esic_no: insertedRow.esic_no,
          });
        }
        if (typeof onSaved === 'function') {
          onSaved(insertedRow || null);
        }
      }
    } catch (error) {
      console.error('Error saving employee:', error);
      const raw = String(error?.message || '');
      const friendly =
        /cannot change your own account status/i.test(raw)
          ? 'Could not update this employee’s login status. Try again after the latest database update is applied, or ask a Super Admin.'
          : raw || 'Failed to save employee.';
      toast.error(friendly);
    } finally {
      setSaving(false);
    }
  };

  const editingEmployee = employee;
  const identityLocked = Boolean(employee?.id) && !identityEditing;
  const accountLocked = Boolean(employee?.id) && !accountEditing;
  const lockIdentity = () => {
    if (!employee?.id) return;
    setFormData((prev) => ({
      ...prev,
      employee_id: employee.employee_id || '',
      employee_code: employee.employee_code || '',
      full_name: employee.full_name || '',
    }));
    setIdentityEditing(false);
  };
  const lockAccount = () => {
    if (!employee?.id) return;
    setFormData((prev) => ({
      ...prev,
      uan_no: employee.uan_no || '',
      esic_no: employee.esic_no || '',
      bank_name: employee.bank_name || '',
      bank_account_no: employee.bank_account_no || '',
      ifsc_code: employee.ifsc_code || '',
    }));
    bankDirtyRef.current = {};
    setAccountEditing(false);
  };
  const accountFieldLocked = accountLocked || salaryFiguresHidden();
  const isPage = variant === 'page';
  const submitLabel = editingEmployee
    ? isPage
      ? 'Save personal details'
      : 'Update Employee'
    : 'Add Employee';
  const showCancelButton = isPage ? showCancel : true;

  const lbl = 'block text-xs font-medium text-gray-700 mb-1';
  const ctrl =
    'w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-transparent';
  const ctrlMuted = 'w-full px-2.5 py-1.5 text-sm border border-gray-200 rounded-md bg-gray-50 text-gray-800';
  const section = 'rounded-lg border border-gray-200 bg-white p-3 space-y-2.5';
  const sectionTitle = 'text-sm font-semibold text-gray-900';
  const grid3 = 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-3 gap-y-2.5';
  const grid4 = 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-3 gap-y-2.5';

  return (
    <form onSubmit={handleSubmit} className={`${isPage ? 'p-4' : ''} space-y-3`}>
      {/* Identity & role */}
      <section className={section}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className={sectionTitle}>Identity &amp; role</h3>
          {employee?.id ? (
            identityEditing ? (
              <button
                type="button"
                onClick={lockIdentity}
                className="h-8 px-2.5 text-xs font-medium text-gray-700 bg-gray-100 rounded-md hover:bg-gray-200"
              >
                Lock code and name
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setIdentityEditing(true)}
                className="h-8 px-2.5 text-xs font-medium text-blue-700 bg-blue-50 rounded-md hover:bg-blue-100"
              >
                Edit code and name
              </button>
            )
          ) : null}
        </div>
        <div className={grid4}>
          <div>
            <label className={lbl}>Employment type *</label>
            <select
              value={formData.employment_type}
              onChange={(e) => handleEmploymentTypeChange(e.target.value)}
              className={ctrl}
              required
            >
              {formData.employment_type ? null : <option value="">Select employment type</option>}
              {EMPLOYMENT_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            {editingEmployee ? (
              <p className="text-[11px] text-amber-700 mt-0.5">
                Changing type keeps the same system ID and employee code.
              </p>
            ) : null}
          </div>
          <div>
            <label className={lbl}>Machine ID</label>
            <div className="relative">
              <input
                type="text"
                value={formData.employee_id}
                readOnly={identityLocked}
                onChange={(e) => {
                  if (identityLocked) return;
                  setFormData({ ...formData, employee_id: e.target.value });
                }}
                className={`${identityLocked ? ctrlMuted : ctrl} font-mono ${identityLocked ? 'pr-8' : ''}`}
                aria-readonly={identityLocked}
              />
              {identityLocked ? (
                <Lock className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" aria-hidden />
              ) : null}
            </div>
          </div>
          <div>
            <label className={lbl}>Employee code</label>
            <div className="relative">
              <input
                type="text"
                value={formData.employee_code}
                readOnly={identityLocked}
                onChange={(e) => {
                  if (identityLocked) return;
                  setFormData({ ...formData, employee_code: e.target.value });
                }}
                className={`${identityLocked ? ctrlMuted : ctrl} ${identityLocked ? 'pr-8' : ''}`}
                placeholder={identityLocked ? '' : 'Optional HR code'}
                aria-readonly={identityLocked}
              />
              {identityLocked ? (
                <Lock className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" aria-hidden />
              ) : null}
            </div>
            {identityEditing &&
            employee?.id &&
            String(employee.employee_code || '').trim() &&
            String(formData.employee_code || '').trim() !== String(employee.employee_code || '').trim() ? (
              <p className="mt-1 text-xs text-amber-700">
                Attendance, leave and comp-off history of {String(employee.employee_code).trim()} will move to the new code.
              </p>
            ) : null}
          </div>
          <div>
            <label className={lbl}>Status</label>
            <select
              value={formData.status}
              onChange={(e) => {
                const nextStatus = e.target.value;
                if (nextStatus === 'Inactive' && !String(formData.date_of_leaving || '').trim()) {
                  toast.warning('Date of Leaving is required for Inactive status.');
                  return;
                }
                setFormData({ ...formData, status: nextStatus });
              }}
              disabled={onboarding}
              className={onboarding ? ctrlMuted : ctrl}
            >
              {statusOptions.map((status) => (
                <option key={status} value={status}>
                  {status}
                </option>
              ))}
            </select>
            {onboarding ? (
              <p className="mt-0.5 text-[11px] text-gray-500">Changes when the candidate joins in Recruitment.</p>
            ) : null}
          </div>
          <div className="sm:col-span-2">
            <label className={lbl}>Employee name *</label>
            <div className="relative">
              <input
                type="text"
                value={formData.full_name}
                readOnly={identityLocked}
                onChange={(e) => {
                  if (identityLocked) return;
                  setFormData({ ...formData, full_name: e.target.value });
                }}
                className={`${identityLocked ? ctrlMuted : ctrl} ${identityLocked ? 'pr-8' : ''}`}
                required
                aria-readonly={identityLocked}
              />
              {identityLocked ? (
                <Lock className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" aria-hidden />
              ) : null}
            </div>
          </div>
          <div>
            <label className={lbl}>Designation *</label>
            <select
              value={formData.designation}
              onChange={(e) => {
                const value = e.target.value;
                setFormData((prev) => ({
                  ...prev,
                  designation: value,
                  designation_other: value === 'Other' ? prev.designation_other : '',
                }));
              }}
              className={ctrl}
              required
            >
              <option value="">Select</option>
              {designations.map((designation) => (
                <option key={designation} value={designation}>
                  {designation}
                </option>
              ))}
            </select>
            {formData.designation === 'Other' ? (
              <input
                type="text"
                value={formData.designation_other}
                onChange={(e) => setFormData({ ...formData, designation_other: e.target.value })}
                placeholder="Enter designation"
                className={`mt-1.5 ${ctrl}`}
                required
              />
            ) : null}
          </div>
          <div>
            <label className={lbl}>Department *</label>
            <select
              value={formData.department}
              onChange={(e) => {
                const value = e.target.value;
                setFormData((prev) => ({
                  ...prev,
                  department: value,
                  department_other: value === 'Other' ? prev.department_other : '',
                }));
              }}
              className={ctrl}
              required
            >
              <option value="">Select</option>
              {departments.map((dept) => (
                <option key={dept} value={dept}>
                  {dept}
                </option>
              ))}
            </select>
            {formData.department === 'Other' ? (
              <input
                type="text"
                value={formData.department_other}
                onChange={(e) => setFormData({ ...formData, department_other: e.target.value })}
                placeholder="Enter department"
                className={`mt-1.5 ${ctrl}`}
                required
              />
            ) : null}
          </div>
          <div>
            <label className={lbl}>Location</label>
            <input
              type="text"
              value={formData.location}
              onChange={(e) => setFormData({ ...formData, location: e.target.value })}
              className={ctrl}
              placeholder="Site / city / branch"
            />
          </div>
        </div>
      </section>

      {/* Employment dates */}
      <section className={section}>
        <h3 className={sectionTitle}>Employment dates</h3>
        <div className={grid4}>
          <div>
            <label className={lbl}>Date of joining *</label>
            <FormDateInput
              value={formData.date_of_joining}
              onChange={(e) => setFormData({ ...formData, date_of_joining: e.target.value })}
              className={ctrl}
              required
            />
          </div>
          <div>
            <label className={lbl}>Date of confirmation</label>
            <FormDateInput
              value={formData.confirmation_date ?? ''}
              onChange={(e) => setFormData({ ...formData, confirmation_date: e.target.value })}
              className={ctrl}
              aria-label="Date of confirmation"
            />
          </div>
          <div>
            <label className={lbl}>
              Date of leaving{formData.status === 'Inactive' ? ' *' : ''}
            </label>
            <FormDateInput
              required={formData.status === 'Inactive'}
              value={formData.date_of_leaving}
              onChange={(e) => setFormData({ ...formData, date_of_leaving: e.target.value })}
              className={ctrl}
            />
          </div>
          <div>
            <label className={lbl}>Date of resignation</label>
            <FormDateInput
              value={formData.date_of_resignation ?? ''}
              onChange={(e) => setFormData({ ...formData, date_of_resignation: e.target.value })}
              className={ctrl}
            />
          </div>
          <div>
            <label className={lbl}>Date of relieving</label>
            <FormDateInput
              value={formData.date_of_relieving ?? ''}
              onChange={(e) => setFormData({ ...formData, date_of_relieving: e.target.value })}
              className={ctrl}
            />
          </div>
          <div>
            <label className={lbl}>F&amp;F done date</label>
            <FormDateInput
              value={formData.fnf_done_date ?? ''}
              onChange={(e) => setFormData({ ...formData, fnf_done_date: e.target.value })}
              className={ctrl}
            />
          </div>
          <div>
            <label className={lbl}>Previous experience (years)</label>
            <input
              type="number"
              value={formData.other_experience}
              onChange={(e) => setFormData({ ...formData, other_experience: e.target.value })}
              className={ctrl}
              min="0"
              step="0.1"
              placeholder="e.g. 3.5"
            />
          </div>
          <div>
            <label className={lbl}>IFSPL experience</label>
            <input
              type="text"
              readOnly
              value={
                formIfsplExperiencePreview != null ? `${formIfsplExperiencePreview} years` : '—'
              }
              className={ctrlMuted}
            />
          </div>
          <div>
            <label className={lbl}>Total experience <span className="font-normal text-gray-400">(IFSPL + previous)</span></label>
            <input
              type="text"
              readOnly
              value={
                formTotalExperiencePreview != null ? `${formTotalExperiencePreview} years` : '—'
              }
              className={ctrlMuted}
            />
          </div>
          <div className="col-span-full">
            <label className={lbl}>Remarks</label>
            <textarea
              value={formData.remarks ?? ''}
              onChange={(e) => setFormData({ ...formData, remarks: e.target.value })}
              rows={3}
              className={ctrl}
              placeholder="Notes about employment dates, confirmation, exit, or other HR remarks"
            />
          </div>
        </div>
      </section>

      {/* Attendance & C/O */}
      <section className={section}>
        <h3 className={sectionTitle}>Attendance &amp; C/O</h3>
        {attendanceFlagsStatus === 'unavailable' ? (
          <p className="text-xs text-gray-500">
            Attendance settings are not available on this server yet. Ask IT to apply the latest database update.
          </p>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-x-3 gap-y-2">
              {ATTENDANCE_FLAG_FIELDS.map((field) => (
                <label key={field.key} className="flex items-start gap-2 text-xs text-gray-700">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={Boolean(attendanceFlags[field.key])}
                    disabled={attendanceFlagsStatus !== 'ready'}
                    onChange={(e) =>
                      setAttendanceFlags((prev) => ({ ...prev, [field.key]: e.target.checked }))
                    }
                  />
                  <span>
                    <span className="font-medium text-gray-800">{field.label}</span>
                    <span className="block text-[11px] text-gray-500">{field.help}</span>
                  </span>
                </label>
              ))}
            </div>
            <p className="text-[11px] text-gray-500">
              Changes apply from today. Ticking again returns the employee to the department&apos;s usual setting.
            </p>
          </>
        )}
      </section>

      {employee?.id ? (
        <EmployeePayrollTagsSection employeeMasterId={employee.id} sectionClass={section} titleClass={sectionTitle} />
      ) : null}

      {/* Personal */}
      <section className={section}>
        <h3 className={sectionTitle}>Personal</h3>
        <div className={grid4}>
          <div>
            <label className={lbl}>Gender</label>
            <select
              value={formData.gender}
              onChange={(e) => setFormData({ ...formData, gender: e.target.value })}
              className={ctrl}
            >
              <option value="">Select</option>
              {genders.map((gender) => (
                <option key={gender} value={gender}>
                  {gender}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={lbl}>Date of birth</label>
            <FormDateInput
              value={formData.date_of_birth}
              onChange={(e) => setFormData({ ...formData, date_of_birth: e.target.value })}
              className={ctrl}
            />
          </div>
          <div>
            <label className={lbl}>Wedding anniversary</label>
            <FormDateInput
              value={formData.date_of_anniversary}
              onChange={(e) => setFormData({ ...formData, date_of_anniversary: e.target.value })}
              className={ctrl}
            />
          </div>
          <div>
            <label className={lbl}>Blood group</label>
            <select
              value={formData.blood_group}
              onChange={(e) => setFormData({ ...formData, blood_group: e.target.value })}
              className={ctrl}
            >
              <option value="">Select</option>
              {bloodGroups.map((group) => (
                <option key={group} value={group}>
                  {group}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={lbl}>Religion</label>
            <select
              value={formData.religion}
              onChange={(e) => setFormData({ ...formData, religion: e.target.value })}
              className={ctrl}
            >
              <option value="">Select</option>
              {religions.map((religion) => (
                <option key={religion} value={religion}>
                  {religion}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={lbl}>Marital status</label>
            <select
              value={formData.marital_status}
              onChange={(e) => setFormData({ ...formData, marital_status: e.target.value })}
              className={ctrl}
            >
              <option value="">Select</option>
              {maritalStatuses.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={lbl}>Identification mark</label>
            <input
              type="text"
              value={formData.identification_mark}
              onChange={(e) => setFormData({ ...formData, identification_mark: e.target.value })}
              className={ctrl}
            />
          </div>
          <div className="flex items-end gap-4 pb-0.5">
            <label className="flex items-center gap-1.5 text-xs text-gray-700">
              <input
                type="checkbox"
                checked={formData.birthday_reminder}
                onChange={(e) => setFormData({ ...formData, birthday_reminder: e.target.checked })}
              />
              Birthday reminder
            </label>
            <label className="flex items-center gap-1.5 text-xs text-gray-700">
              <input
                type="checkbox"
                checked={formData.anniversary_reminder}
                onChange={(e) =>
                  setFormData({ ...formData, anniversary_reminder: e.target.checked })
                }
              />
              Anniversary reminder
            </label>
          </div>
        </div>
      </section>

      {/* Family */}
      <section className={section}>
        <h3 className={sectionTitle}>Family</h3>
        <div className={grid4}>
          <div>
            <label className={lbl}>Father&apos;s name</label>
            <input
              type="text"
              value={formData.father_name}
              onChange={(e) => setFormData({ ...formData, father_name: e.target.value })}
              className={ctrl}
            />
          </div>
          <div>
            <label className={lbl}>Mother&apos;s name</label>
            <input
              type="text"
              value={formData.mother_name}
              onChange={(e) => setFormData({ ...formData, mother_name: e.target.value })}
              className={ctrl}
            />
          </div>
          <div>
            <label className={lbl}>Spouse name</label>
            <input
              type="text"
              value={formData.spouse_name}
              onChange={(e) => setFormData({ ...formData, spouse_name: e.target.value })}
              className={ctrl}
            />
          </div>
          <div className="hidden lg:block" aria-hidden="true" />
          <div>
            <label className={lbl}>Son&apos;s name</label>
            <input
              type="text"
              value={formData.son_name}
              onChange={(e) => setFormData({ ...formData, son_name: e.target.value })}
              className={ctrl}
            />
          </div>
          <div>
            <label className={lbl}>Son&apos;s DOB</label>
            <FormDateInput
              value={formData.son_dob}
              onChange={(e) => setFormData({ ...formData, son_dob: e.target.value })}
              className={ctrl}
            />
          </div>
          <div>
            <label className={lbl}>Daughter&apos;s name</label>
            <input
              type="text"
              value={formData.daughter_name}
              onChange={(e) => setFormData({ ...formData, daughter_name: e.target.value })}
              className={ctrl}
            />
          </div>
          <div>
            <label className={lbl}>Daughter&apos;s DOB</label>
            <FormDateInput
              value={formData.daughter_dob}
              onChange={(e) => setFormData({ ...formData, daughter_dob: e.target.value })}
              className={ctrl}
            />
          </div>
        </div>
      </section>

      {/* IDs & bank */}
      <section className={section}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 min-w-0">
            <h3 className={sectionTitle}>IDs &amp; bank</h3>
            {!String(formData.bank_account_no || '').trim() &&
            !String(formData.ifsc_code || '').trim() ? (
              <p className="text-[11px] text-amber-800">
                No account / IFSC yet — import bank details or unlock Edit to enter here.
              </p>
            ) : (
              <p className="text-[11px] text-emerald-800">
                Account on file
                {salaryFiguresHidden()
                  ? ` · ${MASKED_SECRET}`
                  : `${formData.bank_account_no ? ` · ${formData.bank_account_no}` : ''}${formData.ifsc_code ? ` · ${formData.ifsc_code}` : ''}`}
              </p>
            )}
          </div>
          {employee?.id && !salaryFiguresHidden() ? (
            accountEditing ? (
              <button
                type="button"
                onClick={lockAccount}
                className="h-8 px-2.5 text-xs font-medium text-gray-700 bg-gray-100 rounded-md hover:bg-gray-200"
              >
                Lock bank / UAN / ESIC
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setAccountEditing(true)}
                className="h-8 px-2.5 text-xs font-medium text-blue-700 bg-blue-50 rounded-md hover:bg-blue-100"
              >
                Edit bank / UAN / ESIC
              </button>
            )
          ) : null}
        </div>
        <div className={grid4}>
          <div>
            <label className={lbl}>Aadhaar</label>
            <input
              type="text"
              value={formData.aadhar_no}
              onChange={(e) => setFormData({ ...formData, aadhar_no: e.target.value })}
              className={ctrl}
            />
          </div>
          <div>
            <label className={lbl}>PAN</label>
            <input
              type="text"
              value={formData.pan_card_no}
              onChange={(e) => setFormData({ ...formData, pan_card_no: e.target.value })}
              className={ctrl}
            />
          </div>
          <div>
            <label className={lbl}>UAN</label>
            <div className="relative">
              <input
                type="text"
                value={salaryFiguresHidden() ? (formData.uan_no ? MASKED_SECRET : '') : formData.uan_no}
                onChange={(e) => {
                  if (accountFieldLocked) return;
                  setBankField('uan_no', e.target.value);
                }}
                className={`${accountFieldLocked ? ctrlMuted : ctrl} ${accountLocked ? 'pr-8' : ''}`}
                autoComplete="off"
                readOnly={accountFieldLocked}
                disabled={salaryFiguresHidden()}
                aria-readonly={accountFieldLocked}
              />
              {accountLocked && !salaryFiguresHidden() ? (
                <Lock className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" aria-hidden />
              ) : null}
            </div>
          </div>
          <div>
            <label className={lbl}>ESIC</label>
            <div className="relative">
              <input
                type="text"
                value={salaryFiguresHidden() ? (formData.esic_no ? MASKED_SECRET : '') : formData.esic_no}
                onChange={(e) => {
                  if (accountFieldLocked) return;
                  setBankField('esic_no', e.target.value);
                }}
                className={`${accountFieldLocked ? ctrlMuted : ctrl} ${accountLocked ? 'pr-8' : ''}`}
                autoComplete="off"
                readOnly={accountFieldLocked}
                disabled={salaryFiguresHidden()}
                aria-readonly={accountFieldLocked}
              />
              {accountLocked && !salaryFiguresHidden() ? (
                <Lock className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" aria-hidden />
              ) : null}
            </div>
          </div>
          <div>
            <label className={lbl}>Bank name</label>
            <div className="relative">
              <input
                type="text"
                value={formData.bank_name}
                onChange={(e) => {
                  if (accountLocked) return;
                  setBankField('bank_name', e.target.value);
                }}
                className={`${accountLocked ? ctrlMuted : ctrl} ${accountLocked ? 'pr-8' : ''}`}
                readOnly={accountLocked}
                aria-readonly={accountLocked}
              />
              {accountLocked ? (
                <Lock className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" aria-hidden />
              ) : null}
            </div>
          </div>
          <div>
            <label className={lbl}>Account number</label>
            <div className="relative">
              <input
                type="text"
                value={salaryFiguresHidden() ? (formData.bank_account_no ? MASKED_SECRET : '') : formData.bank_account_no}
                onChange={(e) => {
                  if (accountFieldLocked) return;
                  setBankField('bank_account_no', e.target.value);
                }}
                className={`${accountFieldLocked ? ctrlMuted : ctrl} ${accountLocked ? 'pr-8' : ''}`}
                autoComplete="off"
                readOnly={accountFieldLocked}
                disabled={salaryFiguresHidden()}
                aria-readonly={accountFieldLocked}
              />
              {accountLocked && !salaryFiguresHidden() ? (
                <Lock className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" aria-hidden />
              ) : null}
            </div>
          </div>
          <div>
            <label className={lbl}>IFSC</label>
            <div className="relative">
              <input
                type="text"
                value={salaryFiguresHidden() ? (formData.ifsc_code ? MASKED_SECRET : '') : formData.ifsc_code}
                onChange={(e) => {
                  if (accountFieldLocked) return;
                  setBankField('ifsc_code', e.target.value.toUpperCase());
                }}
                className={`${accountFieldLocked ? ctrlMuted : ctrl} ${accountLocked ? 'pr-8' : ''}`}
                autoComplete="off"
                readOnly={accountFieldLocked}
                disabled={salaryFiguresHidden()}
                aria-readonly={accountFieldLocked}
              />
              {accountLocked && !salaryFiguresHidden() ? (
                <Lock className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" aria-hidden />
              ) : null}
            </div>
          </div>
        </div>
      </section>

      {/* Contact */}
      <section className={section}>
        <h3 className={sectionTitle}>Contact &amp; address</h3>
        <div className={grid3}>
          <div>
            <label className={lbl}>Mobile</label>
            <input
              type="tel"
              value={formData.personal_no}
              onChange={(e) => setFormData({ ...formData, personal_no: e.target.value })}
              className={ctrl}
            />
          </div>
          <div>
            <label className={lbl}>Email</label>
            <input
              type="email"
              value={formData.email_id}
              onChange={(e) => setFormData({ ...formData, email_id: e.target.value })}
              className={ctrl}
            />
          </div>
          <div>
            <label className={lbl}>Emergency contact</label>
            <input
              type="tel"
              value={formData.emergency_no}
              onChange={(e) => setFormData({ ...formData, emergency_no: e.target.value })}
              className={ctrl}
            />
          </div>
          <div className="sm:col-span-2 lg:col-span-3">
            <label className={lbl}>Qualification</label>
            <input
              type="text"
              value={formData.qualification}
              onChange={(e) => setFormData({ ...formData, qualification: e.target.value })}
              className={ctrl}
            />
          </div>
          <div className="sm:col-span-2 lg:col-span-3">
            <label className={lbl}>Current address</label>
            <textarea
              value={formData.address}
              onChange={(e) => setFormData({ ...formData, address: e.target.value })}
              rows={2}
              className={ctrl}
            />
          </div>
          <div className="sm:col-span-2 lg:col-span-3">
            <label className={lbl}>Permanent address</label>
            <textarea
              value={formData.full_address}
              onChange={(e) => setFormData({ ...formData, full_address: e.target.value })}
              rows={2}
              className={ctrl}
            />
          </div>
        </div>
      </section>

      {/* Hierarchy */}
      <section className={section}>
        <h3 className={sectionTitle}>Org hierarchy</h3>
        <div className={grid3}>
          <ManagerSearchSelect
            label="L1 manager (direct)"
            hint="Leave empty if not assigned."
            valueCode={formData.l1_manager_code}
            valueName={formData.l1_manager_name}
            candidates={managerCandidates}
            onChange={({ code, name }) =>
              setFormData((prev) => ({
                ...prev,
                l1_manager_code: code,
                l1_manager_name: name,
              }))
            }
          />
          <ManagerSearchSelect
            label="L2 manager (skip-level)"
            hint="Used for L2 leave approval."
            valueCode={formData.l2_manager_code}
            valueName={formData.l2_manager_name}
            candidates={managerCandidates}
            onChange={({ code, name }) =>
              setFormData((prev) => ({
                ...prev,
                l2_manager_code: code,
                l2_manager_name: name,
              }))
            }
          />
          <div>
            <label className={lbl}>Hierarchy Sr.No.</label>
            <input
              type="number"
              min="0"
              step="1"
              value={formData.hierarchy_sort_order}
              onChange={(e) =>
                setFormData((prev) => ({ ...prev, hierarchy_sort_order: e.target.value }))
              }
              className={ctrl}
              placeholder="Optional"
            />
            <button
              type="button"
              className="mt-1 text-[11px] font-medium text-blue-700 hover:text-blue-900"
              onClick={() =>
                setFormData((prev) => ({
                  ...prev,
                  hierarchy_sort_order: String(suggestNextHierarchySortOrder(employees)),
                }))
              }
            >
              Next available ({suggestNextHierarchySortOrder(employees)})
            </button>
          </div>
        </div>
      </section>

      <div className="flex justify-end gap-2 pt-1">
        {showCancelButton ? (
          <button
            type="button"
            onClick={handleCancel}
            className="px-3 py-1.5 text-sm text-gray-700 bg-gray-100 rounded-md hover:bg-gray-200"
            disabled={saving}
          >
            Cancel
          </button>
        ) : null}
        <button
          type="submit"
          className="px-3 py-1.5 text-sm bg-blue-600 text-white rounded-md hover:bg-blue-700 disabled:opacity-60"
          disabled={saving}
        >
          {submitLabel}
        </button>
      </div>
    </form>
  );
}
