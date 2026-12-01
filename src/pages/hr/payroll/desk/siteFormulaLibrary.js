/** Site salary-sheet formulas. The same component is repeated when a site uses a different calculation. */

let sequence = 0;

function row(component, formula, sites = "") {
  sequence += 1;
  return { id: `sf-${sequence}`, component, formula, sites };
}

export const SITE_FORMULA_LIBRARY = [
  row("Earned basic", "Basic rate per day * Present days", "Rubamin; Sajjan; Coromandel; Balrampur Chinni Mills; Grasim Kosamba; AMNS PORT; JSPL, Angul"),
  row("Earned basic", "Basic rate per day * Paid days", "AMNS PORT; Rubamin"),
  row("Earned basic", "Total earning * 50/100, rounded off", "SUSTRO"),
  row("Earned basic", "Total earning * 50/100", "Dorf Ketal (Mundra)"),
  row("Earned basic + PH amount", "Basic fixed / Working days = Per rate * Paid days + NH PH", "DNL ROHA"),

  row("HRA", "Earned basic * 50%", "Sajjan; AMNS PORT; SUSTRO; Dorf Ketal (Mundra)"),
  row("HRA", "Earned basic * 25%", "Rubamin"),
  row("HRA", "Earned basic * 20%", "JSPL, Angul"),
  row("HRA", "Earned basic * 40%", "Coromandel"),
  row("HRA", "Earned basic * 30%", "Balrampur Chinni Mills"),
  row("HRA", "6000 / Working days * Paid days", "DNL ROHA"),
  row("HRA", "Total earning - Earned basic - Leave salary - Bonus", "Grasim Kosamba"),

  row("Leave salary", "Earned basic * 5%", "Rubamin; Sajjan; Coromandel; Dorf Ketal (Mundra); Balrampur Chinni Mills; Grasim Kosamba; AMNS PORT; Jubilant Savli"),
  row("Leave salary", "Earned basic * 5%, rounded off", "SUSTRO"),
  row("Leave salary", "Earned basic * 5.77%", "JSPL, Angul"),
  row("Leave", "(Earned basic + PH amount) * 5%", "DNL ROHA"),

  row("Bonus", "Earned basic * 8.33%", "Sajjan; Balrampur Chinni Mills; Grasim Kosamba; SUSTRO; JSPL, Angul"),

  row("Conveyance allowance", "Gross earning - Earned basic - HRA - Leave wages - Amount of NH", "Rubamin"),
  row("Conveyance allowance", "Gross earning - Earned basic - Leave wages - House rent allowance", "Coromandel"),
  row("Conveyance allowance", "Gross earning - Earned basic - Leave salary - HRA - Bonus - NH/PH", "Balrampur Chinni Mills"),
  row("Conveyance allowance", "Gross salary - Earned basic - HRA - Leave salary - NH/PH - Bonus", "JSPL, Angul"),
  row("Conveyance allowance", "1500 / Working days * Present days", "Sajjan"),
  row("Conveyance allowance", "Total earning - Earned basic - Leave salary - Bonus - HRA - Conveyance allowance", "SUSTRO"),

  row("Other allowances", "Total earning - Earned basic - Leave wages - HRA", "DNL ROHA"),
  row("Other allowances", "Total earning - Earned basic - HRA - Leave wages", "AMNS PORT"),
  row("Other allowance", "Total earning - Earned basic - D.A.", "PPG Asian"),
  row("Other allowance", "Gross earning - Earned basic - HRA - Leave salary - Conveyance allowance", "Sajjan"),

  row("Total earning", "Salary rate / Working days * Present days", "DNL ROHA; Rubamin; Sajjan; Dorf Ketal (Mundra); PPG Asian; Jubilant Savli; Balrampur Chinni Mills; Grasim Kosamba; AMNS PORT; SUSTRO; JSPL, Angul"),
  row("Total earning", "Salary rate per day * Present days", "Coromandel"),

  row("Total duty", "Paid days + Weekly off - OT days", "Rubamin"),
  row("Total duty", "Present days + Weekly off OT", "Sajjan"),
  row("Total duty", "Weekly off OT + Paid days", "PPG Asian"),
  row("Total duty", "Paid days + NH PH", "DNL ROHA"),

  row("OT amount", "Salary rate / Working days * OT duty * 2", "DNL ROHA"),
  row("OT amount", "Salary rate / Working days * OT duty", "JSPL, Angul OT sheet"),
  row("OT amount", "Salary rate / Working days * OT days", "AMNS PORT OT sheet"),
  row("OT amount", "(Basic + D.A.) * Weekly off OT * 2", "PPG Asian"),
  row("OT amount", "Basic rate * Offs OT * 2", "SUSTRO"),
  row("OT amount", "Basic rate per day * OT duty", "Dorf Ketal (Mundra)"),
  row("OT amount", "Salary rate * OT duty", "Coromandel"),
  row("OT amount", "Basic rate per day * 2 * OT hours (incomplete as supplied)", "Grasim Kosamba"),
  row("OT amount", "Salary rate / Working days * OT duty", "Jubilant Savli"),

  row("NH/PH amount", "Salary rate / Working days * NH/PH", "DNL ROHA"),
  row("Amount of NH PH", "Basic rate per day * 2", "Coromandel; AMNS PORT"),
  row("Amount of NH", "Basic rate per day * Paid days * 3/12 * 2/27", "Rubamin"),
  row("NH/PH", "Basic rate per day * 1 * 2", "Jubilant Savli"),
  row("NH PH", "(Basic + D.A.) * 2", "PPG Asian"),
  row("Amount of NH PH", "Earned basic * 8 * 2 / 12 / Working days", "Dorf Ketal (Mundra)"),
  row("NH/PH", "Basic rate * Paid days * 10/12 * 2 / Working days", "Balrampur Chinni Mills"),
  row("NH", "Basic rate per day", "Grasim Kosamba"),
  row("NH", "Basic rate is given", "SUSTRO"),

  row("PF amount", "PF wages * 12%", "Rubamin"),
  row("PF amount", "Earned basic * 12%", "Coromandel; Dorf Ketal (Mundra); Grasim Kosamba"),
  row("PF amount", "PF wages basic * 12%", "Balrampur Chinni Mills"),
  row("PF amount", "PF wages limit * 12%", "DNL ROHA; SUSTRO; AMNS PORT; PPG Asian; Jubilant Savli; JSPL, Angul"),
  row("PF amount", "PF basic wages limit * 12%", "Sajjan"),

  row("ESIC", "Earned basic * 0.75%", "Rubamin; Sajjan; Coromandel; Dorf Ketal (Mundra); Grasim Kosamba; AMNS PORT; Jubilant Savli"),
  row("ESIC", "(Earned basic + PH amount) * 0.75%", "DNL ROHA"),

  row("Professional tax", "200, as per the state", "DNL ROHA; Rubamin; Sajjan; Coromandel; Dorf Ketal (Mundra); PPG Asian; Jubilant Savli; Balrampur Chinni Mills; Grasim Kosamba; AMNS PORT; JSPL, Angul"),

  row("Total deduction", "PF amount + ESIC + Professional tax + Held", "DNL ROHA; Rubamin; Coromandel; Grasim Kosamba; AMNS PORT"),
  row("Total deduction", "PF amount + Held", "Balrampur Chinni Mills; SUSTRO"),
  row("Total deduction", "PF amount + PF arrears", "JSPL, Angul"),
  row("Total deduction", "PF amount - ESIC - Professional tax (as supplied)", "Jubilant Savli"),
  row("Total deduction", "PF amount + Professional tax", "PPG Asian"),

  row("Net payable", "Gross salary - Total deduction", "Sites where this is the stated formula"),
  row("Payable amount", "Amount - Held", "DNL ROHA Admin and Mobile; DNL ROHA Rest Duty; Rubamin Admin and Mobile; PPG Asian TPT; PPG Asian Voucher; AMNS PORT Admin and Mobile"),
  row("Payable OT amount", "OT amount - Held", "AMNS PORT OT sheet"),
  row("Net payable", "Conveyance amount - Conveyance amount held", "AMNS PORT TPT allowance"),
  row("Net payable", "Amount - Held. Formula was not fully specified.", "Sajjan incentive"),
];
