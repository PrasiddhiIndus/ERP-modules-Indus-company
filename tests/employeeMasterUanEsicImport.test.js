import { describe, expect, it } from "vitest";
import { cleanBankImportValue, buildMasterPatchFromBankRow } from "../src/lib/salaryBankExcel.js";
import { buildEmployeeMasterImportPreview } from "../src/pages/admin/employeeMaster/employeeMasterSheetImport.js";

describe("UAN / ESIC import from Oct Master style sheet", () => {
  it("maps NA and Exempted to Exempted for ESIC", () => {
    expect(cleanBankImportValue("NA", { keepExempted: true })).toBe("Exempted");
    expect(cleanBankImportValue("exempted", { keepExempted: true })).toBe("Exempted");
    expect(cleanBankImportValue("3813964587", { keepExempted: true })).toBe("3813964587");
  });

  it("builds a patch with only UAN / ESIC — never code or name", () => {
    const patch = buildMasterPatchFromBankRow({
      empCodeRaw: "0001",
      employeeName: "Balagopal Raghavan Vyleril",
      uanNo: "101580610735",
      esicNo: "Exempted",
    });
    expect(patch.uan_no).toBe("101580610735");
    expect(patch.esic_no).toBe("Exempted");
    expect(patch.employee_code).toBeUndefined();
    expect(patch.full_name).toBeUndefined();
  });

  it("updates UAN / ESIC for an existing code and leaves name and code locked", () => {
    const preview = buildEmployeeMasterImportPreview(
      [
        {
          "Employee Code": "0001",
          "Name of member": "Someone Else In Sheet",
          Uan: "101580610735",
          "Esic Number": "Exempted",
        },
      ],
      [
        {
          id: 10,
          employee_code: "0001",
          full_name: "Balagopal Raghavan Vyleril",
          uan_no: "",
          esic_no: "",
        },
      ]
    );
    expect(preview.newEmployees).toHaveLength(0);
    expect(preview.updates).toHaveLength(1);
    expect(preview.updates[0].employeeCode).toBe("0001");
    expect(preview.updates[0].fullName).toBe("Balagopal Raghavan Vyleril");
    const fields = preview.updates[0].changes.map((c) => c.field);
    expect(fields).toContain("uan_no");
    expect(fields).toContain("esic_no");
    expect(fields).not.toContain("employee_code");
    expect(fields).not.toContain("full_name");
    expect(preview.updates[0].changes.find((c) => c.field === "esic_no").importValue).toBe(
      "Exempted"
    );
  });

  it("matches 1 to master code 0001 and stores ESIC NA as Exempted", () => {
    const preview = buildEmployeeMasterImportPreview(
      [
        {
          "Employee Code": "1",
          "Name of member": "Balagopal Raghavan Vyleril",
          Uan: "101580610735",
          "Esic Number": "NA",
        },
      ],
      [
        {
          id: 10,
          employee_code: "0001",
          full_name: "Balagopal Raghavan Vyleril",
          uan_no: "",
          esic_no: "",
        },
      ]
    );
    expect(preview.updates).toHaveLength(1);
    expect(preview.updates[0].employeeCode).toBe("0001");
    expect(preview.updates[0].fullName).toBe("Balagopal Raghavan Vyleril");
    expect(preview.updates[0].changes.find((c) => c.field === "esic_no").importValue).toBe(
      "Exempted"
    );
  });
});
