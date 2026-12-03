import React, { useCallback, useRef, useState } from "react";
import { Download, Upload } from "lucide-react";
import { Modal } from "../../../components/erpUi";
import { supabase } from "../../../lib/supabase";
import {
  downloadSalaryBankSampleSheet,
  parseSalaryBankImportFile,
} from "../../../lib/salaryBankExcel";
import {
  applyNov2026PfEsicMasterToEmployeeMaster,
  applySalaryBankImportToMaster,
} from "../../../lib/salaryBankImportApply";
import { restoreDepartmentsWipedByPfSheetImport } from "../../../lib/employeeMasterDepartmentRestore";
import { toast } from "../../../lib/toast";
import { confirmDialog } from "../../../lib/dialog";

const PREVIEW_ROWS = 12;

/**
 * Upload Indus salary bank Excel sheets → match Emp. Code → save onto employee master
 * (and return matched rows so Salary Processing can fill the current month).
 */
export function SalaryBankImportModal({ open, employees = [], onClose, onImported }) {
  const fileRef = useRef(null);
  const [parseErrors, setParseErrors] = useState([]);
  const [matched, setMatched] = useState([]);
  const [unmatched, setUnmatched] = useState([]);
  const [skipped, setSkipped] = useState(0);
  const [busy, setBusy] = useState(false);
  const [fileName, setFileName] = useState("");

  const resetState = useCallback(() => {
    setParseErrors([]);
    setMatched([]);
    setUnmatched([]);
    setSkipped(0);
    setFileName("");
    if (fileRef.current) fileRef.current.value = "";
  }, []);

  const handleClose = useCallback(() => {
    if (busy) return;
    resetState();
    onClose?.();
  }, [busy, onClose, resetState]);

  const downloadTemplate = useCallback(() => {
    downloadSalaryBankSampleSheet(employees);
  }, [employees]);

  const handleFile = useCallback(
    async (file) => {
      if (!file) return;
      setParseErrors([]);
      setMatched([]);
      setUnmatched([]);
      setSkipped(0);
      setFileName(file.name || "");
      try {
        const result = await parseSalaryBankImportFile(file, { employees });
        setParseErrors(result.errors || []);
        setMatched(result.rows || []);
        setUnmatched(result.unmatched || []);
        setSkipped(result.skipped || 0);
        if (!(result.rows || []).length && !(result.unmatched || []).length) {
          toast.error((result.errors || []).join(" ") || "No employee rows found in this file.");
        }
      } catch (e) {
        console.error("Salary bank import: parse failed", e);
        toast.error(e?.message || "Could not read this file.");
        setMatched([]);
        setUnmatched([]);
      } finally {
        if (fileRef.current) fileRef.current.value = "";
      }
    },
    [employees]
  );

  const handleImport = useCallback(async () => {
    if ((!matched.length && !unmatched.length) || busy) return;
    setBusy(true);
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error("Session expired. Please log in again.");

      const result = await applySalaryBankImportToMaster(
        { rows: matched, unmatched },
        { employees, user }
      );

      const warnParts = [];
      if (parseErrors.length) warnParts.push(parseErrors.slice(0, 2).join(" "));
      if (result.failures?.length) {
        warnParts.push(`Could not save ${result.failures.length} employee profile(s).`);
      }
      const fullMessage = `${result.message}${skipped ? ` · skipped ${skipped}` : ""}${
        fileName ? ` from ${fileName}` : ""
      }.${warnParts.length ? ` ${warnParts.join(" ")}` : ""}`;

      toast.success("Bank details saved", fullMessage);
      onImported?.({
        message: fullMessage,
        rows: [...matched, ...(result.createdRows || [])],
        unmatched: [],
        updated: result.updated,
        created: result.created,
      });
      resetState();
      onClose?.();
    } catch (e) {
      console.error("Salary bank import: save failed", e);
      toast.error(e?.message || "Could not save bank details. Please try again.");
    } finally {
      setBusy(false);
    }
  }, [
    busy,
    employees,
    fileName,
    matched,
    onClose,
    onImported,
    parseErrors,
    resetState,
    skipped,
    unmatched,
  ]);

  const handleApplyNov2026PfEsic = useCallback(async () => {
    if (busy) return;
    const ok = await confirmDialog({
      title: "Save Nov 2026 UAN / ESIC?",
      message:
        "This updates Employee Master UAN and ESIC for all matched Emp Codes from the Nov 2026 payroll master (178 employees). Blank / NA ESIC becomes Exempted. Department is not changed. Indus One and website salary slips both use these values.",
      confirmLabel: "Save UAN / ESIC",
    });
    if (!ok) return;
    setBusy(true);
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error("Session expired. Please log in again.");
      const result = await applyNov2026PfEsicMasterToEmployeeMaster({ employees, user });
      toast.success("UAN / ESIC saved", result.message || "Employee Master updated.");
      onImported?.({
        message: result.message,
        rows: [],
        unmatched: [],
        updated: result.updated,
        created: result.created,
      });
      resetState();
      onClose?.();
    } catch (e) {
      console.error("Nov 2026 PF/ESIC apply failed", e);
      toast.error(e?.message || "Could not save UAN / ESIC. Please try again.");
    } finally {
      setBusy(false);
    }
  }, [busy, employees, onClose, onImported, resetState]);

  const handleRestoreDepartments = useCallback(async () => {
    if (busy) return;
    const ok = await confirmDialog({
      title: "Restore departments?",
      message:
        "This reverts Employee Master departments that were overwritten to Staff (or other PF-sheet labels) back to the previous department from change history. Only rows still showing those labels are updated.",
      confirmLabel: "Restore departments",
    });
    if (!ok) return;
    setBusy(true);
    try {
      const result = await restoreDepartmentsWipedByPfSheetImport();
      if (result.restored > 0) {
        toast.success("Departments restored", result.message);
        onImported?.({
          message: result.message,
          rows: [],
          unmatched: [],
          updated: result.restored,
          created: 0,
        });
      } else {
        toast.info(result.message || "Nothing to restore.");
      }
    } catch (e) {
      console.error("Department restore failed", e);
      toast.error(e?.message || "Could not restore departments. Please try again.");
    } finally {
      setBusy(false);
    }
  }, [busy, onImported]);

  const previewMatched = matched.slice(0, PREVIEW_ROWS);
  const previewUnmatched = unmatched.slice(0, 8);

  return (
    <Modal
      open={open}
      title="Upload employee bank details"
      onClose={handleClose}
      widthClass="max-w-4xl"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[11px] text-gray-500">
            {matched.length || unmatched.length
              ? `${matched.length} matched · ${unmatched.length} will create new profiles if missing`
              : "Upload a salary bank Excel sheet, or save the Nov 2026 UAN / ESIC master"}
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={handleClose}
              disabled={busy}
              className="h-8 px-3 rounded border border-gray-300 bg-white text-xs disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleImport}
              disabled={busy || (!matched.length && !unmatched.length)}
              className="h-8 px-3 rounded-lg bg-accent text-white text-xs font-semibold disabled:opacity-60"
            >
              {busy ? "Saving…" : "Save details"}
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-4 text-xs">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={downloadTemplate}
            disabled={busy}
            className="inline-flex items-center gap-2 h-8 px-3 rounded-lg border border-gray-300 bg-white text-xs font-semibold hover:bg-gray-50 disabled:opacity-60"
          >
            <Download className="w-3.5 h-3.5" />
            Download sample sheet
          </button>
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={busy}
            className="inline-flex items-center gap-2 h-8 px-3 rounded-lg border border-indigo-300 bg-indigo-50 text-indigo-900 text-xs font-semibold hover:bg-indigo-100 disabled:opacity-60"
          >
            <Upload className="w-3.5 h-3.5" />
            Upload file
          </button>
          <button
            type="button"
            onClick={() => void handleApplyNov2026PfEsic()}
            disabled={busy}
            className="inline-flex items-center gap-2 h-8 px-3 rounded-lg border border-emerald-300 bg-emerald-50 text-emerald-900 text-xs font-semibold hover:bg-emerald-100 disabled:opacity-60"
            title="Write Nov 2026 PF/ESIC numbers onto Employee Master by Emp Code"
          >
            Save Nov 2026 UAN / ESIC
          </button>
          <button
            type="button"
            onClick={() => void handleRestoreDepartments()}
            disabled={busy}
            className="inline-flex items-center gap-2 h-8 px-3 rounded-lg border border-rose-300 bg-rose-50 text-rose-900 text-xs font-semibold hover:bg-rose-100 disabled:opacity-60"
            title="Revert departments overwritten to Staff / PF-sheet labels using change history"
          >
            Restore departments
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleFile(file);
            }}
          />
          {fileName ? (
            <span className="inline-flex items-center h-8 px-2 text-[11px] text-slate-600">{fileName}</span>
          ) : null}
        </div>

        {parseErrors.length > 0 && (matched.length > 0 || unmatched.length > 0) ? (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900 space-y-1">
            {parseErrors.slice(0, 5).map((msg) => (
              <p key={msg}>{msg}</p>
            ))}
            {parseErrors.length > 5 ? <p>…and {parseErrors.length - 5} more warning(s).</p> : null}
          </div>
        ) : null}

        {previewMatched.length > 0 ? (
          <div className="rounded-lg border border-gray-200 overflow-hidden">
            <div className="bg-gray-50 px-3 py-2 text-[11px] font-semibold text-gray-700">
              Matched preview ({Math.min(previewMatched.length, matched.length)} of {matched.length})
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-[11px]">
                <thead>
                  <tr className="border-b border-gray-200 bg-white text-left text-gray-500">
                    <th className="px-2 py-1.5 font-semibold">Code</th>
                    <th className="px-2 py-1.5 font-semibold">Name</th>
                    <th className="px-2 py-1.5 font-semibold">Account</th>
                    <th className="px-2 py-1.5 font-semibold">IFSC</th>
                    <th className="px-2 py-1.5 font-semibold">UAN</th>
                    <th className="px-2 py-1.5 font-semibold">Note</th>
                  </tr>
                </thead>
                <tbody>
                  {previewMatched.map((r) => (
                    <tr key={`${r.empCode}-${r.sheetRow}`} className="border-b border-gray-100">
                      <td className="px-2 py-1.5 tabular-nums">{r.empCode}</td>
                      <td className="px-2 py-1.5">{r.employeeName || r.masterName || "—"}</td>
                      <td className="px-2 py-1.5 tabular-nums">{r.accountNo || "—"}</td>
                      <td className="px-2 py-1.5">{r.ifsc || "—"}</td>
                      <td className="px-2 py-1.5 tabular-nums">{r.uanNo || "—"}</td>
                      <td className="px-2 py-1.5 text-amber-800">
                        {r.matchStatus === "left"
                          ? r.confirmationNote || "Left"
                          : r.matchStatus === "new_flag"
                            ? r.confirmationNote || "New"
                            : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}

        {previewUnmatched.length > 0 ? (
          <div className="rounded-lg border border-amber-200 overflow-hidden">
            <div className="bg-amber-50 px-3 py-2 text-[11px] font-semibold text-amber-900">
              Not in Employee Master yet ({unmatched.length}) — Save will create basic profiles with these
              account details
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-[11px]">
                <thead>
                  <tr className="border-b border-amber-100 bg-white text-left text-amber-800/80">
                    <th className="px-2 py-1.5 font-semibold">Code</th>
                    <th className="px-2 py-1.5 font-semibold">Name</th>
                    <th className="px-2 py-1.5 font-semibold">Account</th>
                  </tr>
                </thead>
                <tbody>
                  {previewUnmatched.map((r) => (
                    <tr key={`u-${r.empCode}-${r.sheetRow}`} className="border-b border-amber-50">
                      <td className="px-2 py-1.5 tabular-nums">{r.empCode}</td>
                      <td className="px-2 py-1.5">{r.employeeName || "—"}</td>
                      <td className="px-2 py-1.5 tabular-nums">{r.accountNo || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}

        <p className="text-[11px] text-gray-500">
          Columns: Employee Code, Name, UAN, ESIC, A/c number, IFSC. Bank import does not change
          department. Use{" "}
          <span className="font-semibold text-emerald-800">Save Nov 2026 UAN / ESIC</span> for the
          payroll master (missing / NA ESIC → Exempted). If departments were overwritten to Staff,
          use <span className="font-semibold text-rose-800">Restore departments</span>.
        </p>
      </div>
    </Modal>
  );
}
