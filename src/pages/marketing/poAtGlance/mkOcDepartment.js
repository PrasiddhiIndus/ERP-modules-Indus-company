/**
 * Marketing (Product Trading) PO At Glance profile for the shared PO At Glance screens (src/pages/projects/oc).
 * Own records and sign-off assignment (mk_oc_* tables, migration 20261202140000), Marketing access,
 * the Product Trading format's three sign-off boxes (User box = the OC creator) and its Word layout (IFSPL/PRT-OC/F&A/006).
 * Fully independent of IEV, Maintenance, Projects, R&M and Commercial PO At Glance.
 */
import {
  ROLES, normalizeAppRole, parseAllowedSubModules, userCanApproveInModules, userCanEditInModules,
} from "../../../config/roles";
import { OC_COMPANY_NAME, OC_FORM_TITLE } from "../../projects/oc/ocModel";

const MODULE_KEYS = ["marketing"];
export const MK_PO_AT_GLANCE_SUBMODULE_KEY = "marketing.po-at-glance";
const SUB_MODULE_KEYS = [MK_PO_AT_GLANCE_SUBMODULE_KEY];

export const MK_OC_SIGNOFF_SLOTS = [
  { slot: "MK_USER", label: "User (Product Trading Dept.)" },
  { slot: "VERTICAL_HEAD", label: "Vertical Head" },
  { slot: "FINANCE", label: "Finance Department" },
];

export const MK_OC_DOC_REF = "IFSPL/PRT-OC/F&A/006, R-0, Eff. Dt.:01/05/2025";

const roleOf = (userProfile) => (userProfile?.role ? normalizeAppRole(userProfile.role) : null);
const hasSubModule = (userProfile) =>
  parseAllowedSubModules(userProfile?.allowed_sub_modules).some((k) => SUB_MODULE_KEYS.includes(k));

/** Create / edit / sign: Marketing editors, or PO At Glance sub-item holders (same rule as the other departments). */
export function mkOcCanEdit(userProfile, accessibleModules) {
  if (userCanEditInModules(userProfile, accessibleModules, MODULE_KEYS)) return true;
  const role = roleOf(userProfile);
  return hasSubModule(userProfile) && (!role || [ROLES.ADMIN, ROLES.MANAGER, ROLES.EXECUTIVE].includes(role));
}

/** Delete: Marketing approvers, or managers / admins with the sub-item. */
export function mkOcCanDelete(userProfile, accessibleModules) {
  if (userCanApproveInModules(userProfile, accessibleModules, MODULE_KEYS)) return true;
  return hasSubModule(userProfile) && [ROLES.ADMIN, ROLES.MANAGER].includes(roleOf(userProfile));
}

/** Change the sign-off assignment: Super Admins and Marketing managers / admins (mirrors mk_oc_current_user_can_configure). */
export function mkOcCanConfigure(userProfile, accessibleModules) {
  if (userCanApproveInModules(userProfile, accessibleModules, MODULE_KEYS)) return true;
  return hasSubModule(userProfile) && [ROLES.ADMIN, ROLES.MANAGER].includes(roleOf(userProfile));
}

export const MARKETING_OC_DEPARTMENT = {
  key: "marketing",
  companyName: OC_COMPANY_NAME,
  docRef: MK_OC_DOC_REF,
  formTitle: OC_FORM_TITLE,
  listSubtitle: "Order confirmation for Marketing (Product Trading) work orders and purchase orders.",
  slots: MK_OC_SIGNOFF_SLOTS,
  /**
   * User (Product Trading Dept.) is the logged-in person creating the OC: their Employee Master name is filled in
   * and the box uses their own signature (signed_user_id). Vertical Head and Finance stay assigned.
   */
  autoCreatorSlot: "MK_USER",
  assigneeCount: "two",
  tables: {
    master: "mk_oc_master",
    security: "mk_oc_security_items",
    conditions: "mk_oc_fixed_conditions",
    penalty: "mk_oc_penalty",
    milestones: "mk_oc_payment_milestones",
    contacts: "mk_oc_contacts",
    signoff: "mk_oc_signoff",
    assignees: "mk_oc_signoff_assignees",
  },
  rpc: { save: "mk_oc_save", employeeOptions: "mk_oc_employee_options" },
  notifyPath: "/api/marketing/oc/signoff-notify",
  /** Events emailed in the PO's own email thread (server/ocSignoffNotifyApi.js OC_NOTIFY_PROFILES). */
  mailEvents: ["created", "stage", "oc_number"],
  accessDeniedMessage: "You do not have access to Marketing PO At Glance.",
  canEdit: mkOcCanEdit,
  canDelete: mkOcCanDelete,
  /** Word export with every saved box's own signature image, name, and signing date and time. */
  buildDocx: async (form) => {
    const [{ buildMkOcDocx }, { loadOcSignatureImages }] = await Promise.all([
      import("./mkWordExport"),
      import("../../projects/oc/ocSignatureImages"),
    ]);
    return buildMkOcDocx(form, { signatures: await loadOcSignatureImages(form, MARKETING_OC_DEPARTMENT) });
  },
};
