/** Task Allotment reference lists (the database accepts any task type; these are the defaults offered). */
export const TASK_TYPES = [
  "BOQ Generation",
  "Client Follow-up",
  "Commissioning/Testing",
  "Cost Estimation",
  "Cost Estimation + Offer Submission",
  "Design Validation + Quantity Calculation",
  "Designing + BOQ",
  "Documentation",
  "Offer Submission",
  "Query Resolution",
  "Site Visit",
];

export const STATUSES = ["Not Started", "Work in Progress", "Completed"];
export const PRIORITIES = ["High", "Medium", "Low"];

export const APPROVAL_LABEL = {
  none: "",
  pending: "Awaiting approval",
  approved: "Approved",
  rejected: "Returned",
};
