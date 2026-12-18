import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FnfResignationDemoPanel } from "../src/pages/adminOperations/employee/FnfResignationDemoPanel.jsx";

describe("F&F resignation demo screen", () => {
  it("renders the two resignation tabs and the three demo employees", () => {
    const html = renderToStaticMarkup(<FnfResignationDemoPanel />);
    expect(html).toContain("Resignation Raised");
    expect(html).toContain("Resignation Accepted");
    expect(html).toContain("Ananya Mehta");
    expect(html).toContain("Vikram Desai");
    expect(html).toContain("Meera Iyer");
    expect(html).toContain("DEMO-FF-01");
    expect(html).toContain("Pending Approval");
    expect(html).toContain("Approved");
    expect(html).toContain("Awaiting HOD");
    expect(html).toContain("do not affect live employee records");
    expect(html).not.toContain("admin_ifsp_employee_master");
  });
});
