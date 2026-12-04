/** The mandatory Employee Master details an onboarding record still needs. Collected details are not asked again. */
import React, { useEffect, useState } from "react";
import { TinyInput, TinySelect } from "../../../components/erpUi";
import { ManagerSearchSelect } from "../../../components/employee/ManagerSearchSelect";
import { supabase } from "../../../lib/supabase";
import { toast } from "../../../lib/toast";
import { validateEmployeeHierarchy } from "../../../lib/employeeHierarchy";
import { EMPLOYMENT_TYPE_OPTIONS } from "../../../utils/employeeMasterReminders";
import {
  missingActivationFields,
  saveOnboardingDetails,
  validateOnboardingDetails,
} from "../../../lib/employeeOnboarding";

const PLACEHOLDERS = {
  aadhar_no: "12 digits",
  pan_card_no: "ABCDE1234F",
  ifsc_code: "SBIN0001234",
  personal_no: "10-digit mobile",
};

export default function OnboardingDetailsForm({ employee, candidate, userEmail, onSaved }) {
  const [values, setValues] = useState({});
  const [managers, setManagers] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const missing = missingActivationFields(employee);
  const needsManager = missing.some((f) => f.key === "l1_manager_code");

  useEffect(() => {
    setValues({});
    setError("");
  }, [employee.id]);

  useEffect(() => {
    if (!needsManager) return undefined;
    let cancelled = false;
    supabase
      .from("admin_ifsp_employee_master")
      .select("id, employee_code, employee_id, full_name, department, designation, status, l1_manager_code")
      .eq("status", "Active")
      .order("full_name", { ascending: true })
      .then(({ data, error: loadError }) => {
        if (cancelled) return;
        if (loadError) setError("Could not load the manager list. Refresh and try again.");
        setManagers(data || []);
      });
    return () => {
      cancelled = true;
    };
  }, [needsManager]);

  if (!missing.length) return null;

  const set = (key, value) => setValues((prev) => ({ ...prev, [key]: value }));
  const filled = missing.filter((f) => String(values[f.key] ?? "").trim());

  const submit = async (e) => {
    e.preventDefault();
    if (saving || !filled.length) return;
    const problem = validateOnboardingDetails(values);
    if (problem) {
      setError(problem);
      return;
    }
    let patch = values;
    if (values.l1_manager_code) {
      const check = validateEmployeeHierarchy(managers, {
        employee_code: employee.employee_code,
        employee_id: employee.employee_id,
        l1_manager_code: values.l1_manager_code,
        l2_manager_code: "",
        hierarchy_sort_order: "",
      });
      if (!check.ok) {
        setError(check.message);
        return;
      }
      patch = {
        ...values,
        l1_manager_code: check.fields.l1_manager_code,
        l1_manager_name: check.fields.l1_manager_name || values.l1_manager_name,
      };
    }
    setSaving(true);
    setError("");
    try {
      const saved = await saveOnboardingDetails(employee, patch, userEmail);
      setValues({});
      const left = missingActivationFields(saved).length;
      toast.success(left ? `Saved. ${left} detail${left === 1 ? "" : "s"} still needed.` : "All mandatory details are complete.");
      onSaved?.(saved);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const field = (item) => {
    if (item.key === "l1_manager_code") {
      return (
        <div key={item.key} className="sm:col-span-2">
          <ManagerSearchSelect
            label={item.label}
            hint={candidate?.reportingTo ? `Appointment letter says: ${candidate.reportingTo}` : undefined}
            valueCode={values.l1_manager_code || ""}
            valueName={values.l1_manager_name || ""}
            candidates={managers}
            onChange={({ code, name }) => setValues((prev) => ({ ...prev, l1_manager_code: code, l1_manager_name: name }))}
          />
        </div>
      );
    }
    return (
      <label key={item.key} className="flex flex-col gap-0.5 text-[11px] text-gray-600">
        {item.label}
        {item.key === "employment_type" ? (
          <>
            <TinySelect value={values.employment_type || ""} onChange={(e) => set("employment_type", e.target.value)} className="w-full">
              <option value="">Select employment type</option>
              {EMPLOYMENT_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </TinySelect>
            {candidate?.offerEmploymentType ? (
              <span className="text-[10px] text-gray-500">Offer says: {candidate.offerEmploymentType}</span>
            ) : null}
          </>
        ) : (
          <TinyInput
            type={item.key === "date_of_joining" ? "date" : "text"}
            value={values[item.key] || ""}
            placeholder={PLACEHOLDERS[item.key] || ""}
            autoComplete="off"
            onChange={(e) => set(item.key, e.target.value)}
            className="w-full"
          />
        )}
      </label>
    );
  };

  return (
    <form onSubmit={submit} className="space-y-2.5 rounded-lg border border-amber-200 bg-amber-50/40 p-3">
      <div>
        <p className="text-xs font-semibold text-gray-900">Complete employee details</p>
        <p className="text-[11px] text-gray-600">
          {missing.length} mandatory detail{missing.length === 1 ? "" : "s"} left. Everything collected in recruitment is already filled in.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">{missing.map(field)}</div>
      {error ? <p role="alert" className="text-[11px] text-red-700">{error}</p> : null}
      <button
        type="submit"
        disabled={saving || !filled.length}
        className="h-8 rounded-lg bg-accent px-3 text-xs font-semibold text-white hover:bg-accent-deep disabled:opacity-50"
      >
        {saving ? "Saving…" : "Save details"}
      </button>
    </form>
  );
}
