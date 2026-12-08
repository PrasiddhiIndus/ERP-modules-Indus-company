import React from "react";
import ReactDOM from "react-dom/client";
import PayslipTemplate from "./pages/admin/employeeMaster/PayslipTemplate.jsx";
import { applyPreviousLwpArrears } from "./lib/salaryPayslips.js";

const person = {
  employee_name: "Sunil K Tiwari",
  employee_code: "5616",
  designation: "J r. Technical",
  department: "R&M",
  date_of_joining: "2022-07-01",
  work_location: "Indus HO",
  uan_no: "100369989503",
  esic_no: "3805768900",
  account_no: "925010019068867",
  pan_card: "AJTPT6981F",
  ifsc: "UTIB0001491",
  annexure_structure: true,
};

/** October processed line: LWP 10 on 27 working days. Full monthly rates. */
const octoberLine = {
  lwp_days: 10,
  total_days: 27,
  basic_full: 14250,
  hra_full: 5700,
  conveyance_full: 4863,
  stat_bonus_full: 1186,
  medical_full: 2500,
  computed_json: { annexure: { ee_pf_full: 1710, ee_esic_full: 106 } },
};

const october = {
  ...person,
  month_label: "October 2026",
  month_key: "2026-10",
  month_days: 27,
  present_days: 17,
  weekly_off: 4,
  lwp_days: 10,
  basic_earned: 8972,
  hra_earned: 3589,
  conveyance_earned: 3062,
  stat_bonus_earned: 747,
  medical_earned: 1574,
  gross_wages: 17944,
  emp_pf: 1077,
  emp_esic: 67,
  pt_amount: 200,
  loan: 5000,
  total_ded: 6344,
  net_salary: 11600,
  voucher_amount: 0,
  processed_on: "2026-10-31",
};

const novemberCurrent = {
  ...person,
  month_label: "November 2026",
  month_key: "2026-11",
  month_days: 26,
  present_days: 22,
  weekly_off: 4,
  lwp_days: 0,
  basic_earned: 14250,
  hra_earned: 5700,
  conveyance_earned: 4863,
  stat_bonus_earned: 1186,
  medical_earned: 2500,
  gross_wages: 28499,
  emp_pf: 1710,
  emp_esic: 106,
  pt_amount: 200,
  loan: 5000,
  total_ded: 7016,
  net_salary: 21483,
  bank_amount: 21483,
  extra_earnings: [],
  voucher_amount: 0,
  processed_on: "2026-11-30",
};

const november = applyPreviousLwpArrears(novemberCurrent, octoberLine);

function Preview() {
  return (
    <div style={{ background: "#e8e8e8", padding: 24, display: "flex", flexDirection: "column", gap: 32 }}>
      <section id="october">
        <h2 style={{ fontFamily: "Arial, sans-serif", margin: "0 0 8px" }}>
          October — LWP 10 — original slip
        </h2>
        <PayslipTemplate payslip={october} />
      </section>
      <section id="november">
        <h2 style={{ fontFamily: "Arial, sans-serif", margin: "0 0 8px" }}>
          November — LWP 0, previous month LWP 10 — arrear slip
        </h2>
        <PayslipTemplate payslip={november} />
      </section>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(<Preview />);
