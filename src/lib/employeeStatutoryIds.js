/**
 * UAN / ESIC for salary slips — normalize for display/storage and look up by employee code.
 * Nov 2026 payroll master (Oct 2026 Master sheet) seeds Employee Master when applied.
 */

export const ESIC_EXEMPTED_LABEL = "Exempted";

/** Same key rules as salary bank import (FTC 41 / FTC-41 / leading zeros). */
export function statutoryEmpCodeKey(code) {
  const raw = String(code ?? "").trim();
  if (!raw) return "";
  if (/^\d+$/.test(raw)) {
    try {
      return BigInt(raw).toString();
    } catch {
      return raw.replace(/^0+/, "") || "0";
    }
  }
  const compact = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return compact.replace(/^([A-Z]+)(\d+)$/, "$1-$2");
}

/** True when ESIC is missing, NA, or explicitly exempted. */
export function isEsicExemptedValue(value) {
  const s = String(value ?? "")
    .trim()
    .replace(/\s+/g, " ");
  if (!s || s === "—" || s === "-" || s === "#") return true;
  if (/^exempted$/i.test(s)) return true;
  if (/^n\/?a$/i.test(s)) return true;
  if (/^nil$/i.test(s) || /^null$/i.test(s) || /^none$/i.test(s)) return true;
  if (/^not\s*(applicable|linked|available)$/i.test(s)) return true;
  return false;
}

/** Digits-only ESIC / IP number, or null if not a usable number. */
export function parseEsicDigits(value) {
  if (isEsicExemptedValue(value)) return null;
  const digits = String(value ?? "").replace(/\D/g, "");
  if (digits.length >= 8 && digits.length <= 17) return digits;
  return null;
}

/** Persist on employee master / payslip JSON. */
export function normalizeEsicForStorage(value) {
  const digits = parseEsicDigits(value);
  return digits || ESIC_EXEMPTED_LABEL;
}

/** Salary-slip label: real number or "Exempted". */
export function formatEsicForPayslip(value) {
  const digits = parseEsicDigits(value);
  return digits || ESIC_EXEMPTED_LABEL;
}

/** Digits-only UAN, or empty. */
export function normalizeUanForStorage(value) {
  const s = String(value ?? "")
    .trim()
    .replace(/\s+/g, "");
  if (!s || isEsicExemptedValue(s)) return "";
  const digits = s.replace(/\D/g, "");
  return digits.length >= 10 ? digits : s;
}

/** Salary-slip UAN label. */
export function formatUanForPayslip(value, emptyLabel = "Not linked") {
  const uan = normalizeUanForStorage(value);
  return uan || emptyLabel;
}

/**
 * Nov 2026 PF/ESIC master — Emp Code → { uan, esic }.
 * Source: PF_ESIC_Numbers_Nov_2026_Payroll.pdf (Oct 2026 Master).
 */
export const PF_ESIC_NOV_2026_ROWS = Object.freeze([
  { empCode: "0001", uan: "101580610735", esic: "Exempted" },
  { empCode: "0002", uan: "100358337860", esic: "Exempted" },
  { empCode: "0003", uan: "101448267920", esic: "Exempted" },
  { empCode: "0004", uan: "100077469923", esic: "Exempted" },
  { empCode: "0005", uan: "101150825566", esic: "Exempted" },
  { empCode: "0023", uan: "100204369713", esic: "Exempted" },
  { empCode: "2653", uan: "101000986417", esic: "Exempted" },
  { empCode: "1196", uan: "100981321257", esic: "Exempted" },
  { empCode: "7428", uan: "102043661202", esic: "3813964587" },
  { empCode: "9588", uan: "101765601935", esic: "3812246182" },
  { empCode: "10026", uan: "102298408554", esic: "3813964418" },
  { empCode: "11078", uan: "102413000540", esic: "3813964736" },
  { empCode: "9851", uan: "102289828683", esic: "3813659475" },
  { empCode: "8774", uan: "100585000393", esic: "Exempted" },
  { empCode: "10861", uan: "102340513370", esic: "3813758475" },
  { empCode: "11144", uan: "102116842513", esic: "3813239221" },
  { empCode: "0014", uan: "100343400577", esic: "Exempted" },
  { empCode: "0091", uan: "100280944954", esic: "Exempted" },
  { empCode: "0074", uan: "100219861035", esic: "Exempted" },
  { empCode: "0507", uan: "100546409414", esic: "Exempted" },
  { empCode: "10935", uan: "101628710336", esic: "Exempted" },
  { empCode: "10199", uan: "101178949680", esic: "3811008415" },
  { empCode: "9195", uan: "100994082577", esic: "3810811497" },
  { empCode: "2654", uan: "100012990607", esic: "Exempted" },
  { empCode: "5152", uan: "101562947785", esic: "3811739198" },
  { empCode: "10050", uan: "102309876356", esic: "3813956103" },
  { empCode: "11143", uan: "102016446354", esic: "3812933795" },
  { empCode: "7466", uan: "101561820346", esic: "Exempted" },
  { empCode: "9725", uan: "102266185185", esic: "3813972021" },
  { empCode: "9942", uan: "101724229770", esic: "3714892624" },
  { empCode: "9160", uan: "102208406182", esic: "3813963784" },
  { empCode: "10377", uan: "102331222162", esic: "3813964051" },
  { empCode: "10537", uan: "102356180244", esic: "3716445784" },
  { empCode: "0378", uan: "100433752547", esic: "Exempted" },
  { empCode: "10912", uan: "102132916437", esic: "3813275623" },
  { empCode: "9210", uan: "101329227976", esic: "3814036950" },
  { empCode: "6026", uan: "101885699737", esic: "Exempted" },
  { empCode: "0065", uan: "100164449655", esic: "Exempted" },
  { empCode: "0042", uan: "100341497771", esic: "Exempted" },
  { empCode: "0272", uan: "100418332400", esic: "Exempted" },
  { empCode: "2720", uan: "101393458996", esic: "Exempted" },
  { empCode: "0796", uan: "100647033516", esic: "Exempted" },
  { empCode: "0149", uan: "100300586458", esic: "Exempted" },
  { empCode: "10862", uan: "100142322873", esic: "Exempted" },
  { empCode: "3752", uan: "101202009814", esic: "Exempted" },
  { empCode: "6215", uan: "101444591591", esic: "3811488964" },
  { empCode: "8831", uan: "102188318162", esic: "3813950907" },
  { empCode: "0792", uan: "100258858023", esic: "Exempted" },
  { empCode: "3748", uan: "101620500601", esic: "3811867729" },
  { empCode: "7751", uan: "101214182752", esic: "3811013593" },
  { empCode: "10920", uan: "102363989207", esic: "3813901008" },
  { empCode: "6548", uan: "101935206378", esic: "3812698926" },
  { empCode: "8363", uan: "102129882246", esic: "3813345017" },
  { empCode: "8364", uan: "101813342269", esic: "4708864375" },
  { empCode: "9216", uan: "102016287139", esic: "3813211124" },
  { empCode: "10919", uan: "101252314170", esic: "3414232186" },
  { empCode: "9724", uan: "101840613861", esic: "3013575679" },
  { empCode: "10913", uan: "101637434567", esic: "3812079386" },
  { empCode: "11007", uan: "102418539297", esic: "3813264358" },
  { empCode: "8508", uan: "101542414297", esic: "3812153639" },
  { empCode: "8929", uan: "100741690130", esic: "3813963906" },
  { empCode: "9758", uan: "101181740043", esic: "Exempted" },
  { empCode: "10133", uan: "100654946511", esic: "3811332459" },
  { empCode: "9218", uan: "102288590105", esic: "3813659954" },
  { empCode: "11200", uan: "101703799661", esic: "3715095047" },
  { empCode: "11174", uan: "101474110781", esic: "3812471634" },
  { empCode: "10571", uan: "102359089237", esic: "3813801374" },
  { empCode: "11145", uan: "101966739503", esic: "3812762200" },
  { empCode: "8720", uan: "101793841682", esic: "3812337234" },
  { empCode: "9962", uan: "102192415871", esic: "3912146449" },
  { empCode: "0032", uan: "100164674217", esic: "3810036539" },
  { empCode: "0097", uan: "100251215292", esic: "3810158234" },
  { empCode: "7467", uan: "100519594460", esic: "3813047454" },
  { empCode: "10572", uan: "101349500989", esic: "3812993509" },
  { empCode: "2661", uan: "101368231100", esic: "Exempted" },
  { empCode: "2859", uan: "101472871150", esic: "Exempted" },
  { empCode: "9347", uan: "101740984110", esic: "Exempted" },
  { empCode: "6956", uan: "101204466564", esic: "Exempted" },
  { empCode: "7016", uan: "101139201387", esic: "3811969384" },
  { empCode: "8140", uan: "102094709177", esic: "3814036967" },
  { empCode: "9563", uan: "102016526993", esic: "3814036978" },
  { empCode: "8365", uan: "101615581126", esic: "Exempted" },
  { empCode: "10049", uan: "102309907401", esic: "Exempted" },
  { empCode: "9694", uan: "102046063637", esic: "3813482734" },
  { empCode: "8993", uan: "101966082545", esic: "3812819328" },
  { empCode: "8677", uan: "101877543433", esic: "3813358311" },
  { empCode: "10102", uan: "101731399338", esic: "3812170310" },
  { empCode: "10177", uan: "102137360867", esic: "3316907582" },
  { empCode: "10336", uan: "102335280853", esic: "NA" },
  { empCode: "10372", uan: "100740672252", esic: "3713645988" },
  { empCode: "10376", uan: "102331883035", esic: "3814037005" },
  { empCode: "10378", uan: "101587756699", esic: "3813491518" },
  { empCode: "11175", uan: "102207021482", esic: "2215300824" },
  { empCode: "7425", uan: "100068661273", esic: "Exempted" },
  { empCode: "0073", uan: "100328936434", esic: "3810265889" },
  { empCode: "8108", uan: "101590317280", esic: "3811804527" },
  { empCode: "3749", uan: "101598095658", esic: "3811819176" },
  { empCode: "4490", uan: "101346815029", esic: "3812185124" },
  { empCode: "5446", uan: "101840429496", esic: "3812464557" },
  { empCode: "8961", uan: "101294097533", esic: "3812429599" },
  { empCode: "10444", uan: "102344973671", esic: "3813767243" },
  { empCode: "10816", uan: "100622554136", esic: "3814037009" },
  { empCode: "6836", uan: "101716102034", esic: "3812140646" },
  { empCode: "0098", uan: "100236742231", esic: "Exempted" },
  { empCode: "5616", uan: "100369989503", esic: "3805768900" },
  { empCode: "6957", uan: "101969236315", esic: "NA" },
  { empCode: "7273", uan: "101339164962", esic: "NA" },
  { empCode: "8579", uan: "100304317986", esic: "3811548431" },
  { empCode: "8723", uan: "101566310418", esic: "3813376509" },
  { empCode: "8679", uan: "101544480118", esic: "3812622328" },
  { empCode: "8680", uan: "101261893018", esic: "3812323863" },
  { empCode: "9149", uan: "101896286715", esic: "3814037021" },
  { empCode: "9490", uan: "102256821108", esic: "3814037027" },
  { empCode: "6385", uan: "101066637688", esic: "Exempted" },
  { empCode: "2086", uan: "101301442052", esic: "3814037034" },
  { empCode: "8962", uan: "102197170032", esic: "NA" },
  { empCode: "FTC 66", uan: "102407021292", esic: "NA" },
  { empCode: "9000", uan: "100079871323", esic: "Exempted" },
  { empCode: "8971", uan: "100647253483", esic: "NA" },
  { empCode: "8972", uan: "100647912790", esic: "Exempted" },
  { empCode: "8973", uan: "101106508471", esic: "Exempted" },
  { empCode: "8974", uan: "100150093540", esic: "3810831474" },
  { empCode: "8975", uan: "100536591603", esic: "Exempted" },
  { empCode: "8976", uan: "101497582788", esic: "Exempted" },
  { empCode: "8977", uan: "101605398613", esic: "3811816652" },
  { empCode: "8978", uan: "101596013976", esic: "3811816736" },
  { empCode: "8979", uan: "100140713139", esic: "Exempted" },
  { empCode: "8980", uan: "101777886517", esic: "Exempted" },
  { empCode: "8981", uan: "101886434025", esic: "3812576944" },
  { empCode: "8982", uan: "101704577402", esic: "Exempted" },
  { empCode: "8983", uan: "100562213531", esic: "3812023641" },
  { empCode: "8984", uan: "101564573675", esic: "3811906846" },
  { empCode: "8985", uan: "101560639234", esic: "3811672077" },
  { empCode: "8986", uan: "101903520790", esic: "Exempted" },
  { empCode: "8987", uan: "101926817325", esic: "Exempted" },
  { empCode: "8988", uan: "101129330372", esic: "3811442510" },
  { empCode: "8989", uan: "101272715932", esic: "3811060012" },
  { empCode: "8994", uan: "101672730997", esic: "NA" },
  { empCode: "8995", uan: "101672760165", esic: "3812023664" },
  { empCode: "8996", uan: "101837662582", esic: "3812453365" },
  { empCode: "8997", uan: "100162918321", esic: "3813206525" },
  { empCode: "8998", uan: "101170704832", esic: "3813171533" },
  { empCode: "9263", uan: "101815771016", esic: "3911149456" },
  { empCode: "9386", uan: "101402147764", esic: "3812178680" },
  { empCode: "9820", uan: "102290921740", esic: "Exempted" },
  { empCode: "9867", uan: "101068794154", esic: "3810882224" },
  { empCode: "10628", uan: "100310841899", esic: "Exempted" },
  { empCode: "10936", uan: "102053150024", esic: "3715350613" },
  { empCode: "10630", uan: "102101128802", esic: "NA" },
  { empCode: "10911", uan: "100228296853", esic: "NA" },
  { empCode: "FTC 06", uan: "101782403070", esic: "NA" },
  { empCode: "FTC 08", uan: "101099656706", esic: "3813171557" },
  { empCode: "FTC 09", uan: "102089130225", esic: "NA" },
  { empCode: "FTC 10", uan: "101105160545", esic: "3813203058" },
  { empCode: "FTC 11", uan: "100575435454", esic: "3813203076" },
  { empCode: "FTC 14", uan: "101194724643", esic: "3811314188" },
  { empCode: "FTC 24", uan: "102278810839", esic: "NA" },
  { empCode: "FTC 30", uan: "102312318778", esic: "3814045255" },
  { empCode: "FTC 39", uan: "101991608768", esic: "3812856632" },
  { empCode: "FTC 40", uan: "100570758647", esic: "3811360455" },
  { empCode: "FTC 41", uan: "101284485912", esic: "3812603279" },
  { empCode: "FTC 42", uan: "102093164589", esic: "3813155951" },
  { empCode: "FTC 43", uan: "102034033681", esic: "3812975552" },
  { empCode: "FTC 44", uan: "102370589237", esic: "3714100654" },
  { empCode: "FTC 47", uan: "102092362655", esic: "3715562628" },
  { empCode: "FTC 48", uan: "102288829420", esic: "3813664552" },
  { empCode: "FTC 50", uan: "100049859998", esic: "3813834959" },
  { empCode: "FTC 57", uan: "102087977993", esic: "3814045226" },
  { empCode: "FTC 58", uan: "100556777641", esic: "3812082396" },
  { empCode: "FTC 59", uan: "102389516735", esic: "3716195326" },
  { empCode: "FTC 60", uan: "102389511525", esic: "Exempted" },
  { empCode: "FTC 61", uan: "102389517798", esic: "3813840115" },
  { empCode: "FTC-69", uan: "102418669571", esic: "3814045214" },
  { empCode: "FTC 71", uan: "101720737032", esic: "NA" },
  { empCode: "FTC - 25", uan: "102131106362", esic: "7118756079" },
  { empCode: "FTC 67", uan: "101698522868", esic: "NA" },
  { empCode: "FTC 70", uan: "101507814233", esic: "NA" },
  { empCode: "FTC 12", uan: "102244300697", esic: "3813564144" },
]);

let _byCode = null;

function buildLookup() {
  if (_byCode) return _byCode;
  const map = new Map();
  for (const row of PF_ESIC_NOV_2026_ROWS) {
    const key = statutoryEmpCodeKey(row.empCode);
    if (!key) continue;
    map.set(key, {
      empCode: row.empCode,
      uan_no: normalizeUanForStorage(row.uan),
      esic_no: normalizeEsicForStorage(row.esic),
    });
  }
  _byCode = map;
  return map;
}

/** Lookup Nov 2026 master by employee code (FTC 41 / FTC-41 / leading zeros OK). */
export function lookupPfEsicByEmpCode(empCode) {
  const key = statutoryEmpCodeKey(empCode);
  if (!key) return null;
  return buildLookup().get(key) || null;
}

/**
 * Resolve UAN + ESIC for a slip by employee code.
 * Nov 2026 PF/ESIC master wins when the Emp Code is in that list; otherwise
 * Employee Master / slip fields are used. Blank / NA ESIC → Exempted.
 */
export function resolveStatutoryIdsForEmployee({
  employeeCode = "",
  uan_no = "",
  esic_no = "",
  uan_number = "",
  esic_number = "",
  uan = "",
  esic = "",
} = {}) {
  const seeded = lookupPfEsicByEmpCode(employeeCode);
  const rawUan = firstNonEmpty(seeded?.uan_no, uan_no, uan_number, uan);
  const rawEsic = firstNonEmpty(seeded?.esic_no, esic_no, esic_number, esic);
  const uanStored = normalizeUanForStorage(rawUan);
  const esicStored = normalizeEsicForStorage(rawEsic);
  return {
    uan_no: uanStored,
    esic_no: esicStored,
    uan_number: uanStored,
    esic_number: esicStored,
  };
}

function firstNonEmpty(...values) {
  for (const value of values) {
    const text = value == null ? "" : String(value).trim();
    if (text && text !== "—") return text;
  }
  return "";
}

/** Rows shaped for applySalaryBankImportToMaster (UAN + ESIC only). */
export function pfEsicNov2026ImportRows() {
  return PF_ESIC_NOV_2026_ROWS.map((row) => ({
    empCode: statutoryEmpCodeKey(row.empCode) || row.empCode,
    empCodeRaw: row.empCode,
    employeeName: null,
    accountNo: null,
    ifsc: null,
    uanNo: normalizeUanForStorage(row.uan) || null,
    esicNo: normalizeEsicForStorage(row.esic),
    department: null,
    designation: null,
    dateOfJoining: null,
    confirmationDate: null,
    leftDate: null,
    isNew: false,
    confirmationNote: null,
  }));
}

/**
 * Plain map for Indus One classic runtime (injected on window).
 * Keys are statutoryEmpCodeKey(empCode) → { uan, esic }.
 */
export function pfEsicLookupPlain() {
  const out = {};
  for (const [key, row] of buildLookup()) {
    out[key] = { uan: row.uan_no || "", esic: row.esic_no || ESIC_EXEMPTED_LABEL };
  }
  return out;
}
