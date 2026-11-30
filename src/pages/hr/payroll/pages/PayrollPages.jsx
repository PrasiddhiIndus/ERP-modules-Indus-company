import { useLocation } from "react-router-dom";
import { viewFromPath } from "../indus/IndusPayrollPage";
import PayrollDesk from "../desk/PayrollDesk";
import { PayrollDemoProvider } from "../desk/PayrollDemoContext";

/**
 * HR Site › Payroll. Frontend demo: the month, sites, and salary sheets
 * stay in this browser session. Other ERP modules are not involved.
 */
export default function PayrollPages() {
  const view = viewFromPath(useLocation().pathname);
  return (
    <PayrollDemoProvider>
      <PayrollDesk view={view} />
    </PayrollDemoProvider>
  );
}
