/**
 * Probation review PDF export — same approach and layout as the approved version
 * ported from Indus One (`src/indus-one/utils/exportNodeToPdf.ts`): the fixed-width
 * appraisal sheet is rendered with html2canvas and sliced onto A4 pages (10 mm margins).
 *
 * What this adds on top of the approved version:
 * - Capture runs on a detached print copy of the sheet. Form controls are replaced by
 *   text before measuring, so page breaks are computed on exactly what is rendered
 *   (and long remarks can no longer push the signature row off the captured canvas).
 * - Each signed stage's persisted signature (data: URL fetched by the caller for THAT
 *   stage's signer) is written into that stage's card, decoded, and sized to its box
 *   with the aspect ratio kept. A signed stage without its image aborts the export.
 * - Page breaks fall between rows/fields/cards (never through one), headings stay with
 *   the content that follows, and each page is filled as far as it can be.
 */
import { forceLightThemeOnClone } from "../../../lib/captureLightTheme";

const A4_CAPTURE_WIDTH_PX = 794; // ~210 mm at 96 dpi
const SIG_MAX_HEIGHT_PX = 72;

/** Elements that must never be split across pages. Innermost matches win. */
const ATOM_SELECTOR = [
  ".pr-doc-title-row",
  ".pr-banner",
  ".pr-stripe",
  ".pr-fld",
  ".pr-stage",
  ".pr-summary",
  "h2.pr-comp",
  ".pr-comp-sub",
  ".pr-rub tr",
  ".pr-recs",
  ".pr-rem > div",
  ".pr-sig",
  ".pr-foot",
  ".pr-doc-head > *",
  ".pr-section > *",
  ".pr-sheet > *",
].join(",");

/** Headings that must sit on the same page as the next block. */
const KEEP_WITH_NEXT_SELECTOR = "h2.pr-comp, .pr-comp-sub";

async function toDataUrl(src) {
  if (!src) return null;
  if (src.startsWith("data:")) return src;
  try {
    const res = await fetch(src);
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(typeof reader.result === "string" ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

async function waitForImage(img) {
  if (img.complete && img.naturalWidth > 0) return true;
  try {
    await img.decode();
  } catch {
    /* fall through to load-event wait */
  }
  if (img.complete && img.naturalWidth > 0) return true;
  return await new Promise((resolve) => {
    const done = (ok) => {
      img.removeEventListener("load", onLoad);
      img.removeEventListener("error", onError);
      clearTimeout(timer);
      resolve(ok && img.naturalWidth > 0);
    };
    const onLoad = () => done(true);
    const onError = () => done(false);
    const timer = setTimeout(() => done(img.complete && img.naturalWidth > 0), 15000);
    img.addEventListener("load", onLoad);
    img.addEventListener("error", onError);
  });
}

/**
 * Detached copy of the sheet for capture. Live React DOM is never mutated.
 * Copies current control values (cloneNode does not) and strips radio names so the
 * copy cannot steal the checked state of the on-screen radios.
 */
function cloneSheetForPrint(node) {
  const copy = node.cloneNode(true);
  const liveControls = node.querySelectorAll("input, textarea, select");
  const copyControls = copy.querySelectorAll("input, textarea, select");
  copyControls.forEach((el, i) => {
    const live = liveControls[i];
    if (!live) return;
    if (el.type === "radio" || el.type === "checkbox") {
      el.removeAttribute("name");
      el.checked = live.checked;
      if (live.checked) el.setAttribute("checked", "");
      else el.removeAttribute("checked");
    } else {
      el.value = live.value;
    }
  });
  copy.removeAttribute("id");
  copy.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
  return copy;
}

/** PDF wording per approval stage (the on-screen card keeps its own labels). */
const PDF_STAGE = {
  l1: { stage: "L1 review", title: "Reporting Manager" },
  l2: { stage: "L2 approval", title: "L2 Approver" },
  hr: { stage: "HR approval", title: "HR Manager" },
  md: { stage: "MD approval", title: "Managing Director" },
};

function el(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/**
 * Rebuild each approval card of the print copy as a signature block:
 *   STAGE n · L1 REVIEW            (stage)
 *   Reporting Manager              (designation / role)
 *   [ signature image, centred ]   (fixed-height area)
 *   ───────────────────────────    (signature line)
 *   Signer name                    (bold)
 *   Emp. code 8973                 (muted)
 *   Signed 28 Oct 2026, 11:57 am   (green) | Pending
 * Plain block flow only — html2canvas mis-paints flex/float inside these cards.
 * Signed stages get their persisted image; a signed stage without one aborts the export.
 */
function placeSignatures(copy, signatureDataUrls, requiredRoles) {
  const doc = copy.ownerDocument;
  const missing = [];
  const cards = Array.from(copy.querySelectorAll(".pr-sig"));
  cards.forEach((card, index) => {
    const role = card.getAttribute("data-sig-role") || "";
    const meta = PDF_STAGE[role] || {};
    const signer = (card.getAttribute("data-sig-signer") || "").trim();
    const code = (card.getAttribute("data-sig-code") || "").trim();
    const signedAt = (card.getAttribute("data-sig-signed-at") || "").trim();
    const label = (card.getAttribute("data-sig-label") || "").trim();
    const dataUrl = signatureDataUrls[role];
    const hasImage = Boolean(dataUrl && String(dataUrl).startsWith("data:image/"));
    const signed = Boolean(signedAt) || requiredRoles.includes(role);

    if (signed && !hasImage) {
      missing.push(role);
      return;
    }

    card.removeAttribute("data-sig-image");
    card.classList.remove("pr-sig-active");
    card.classList.add("pr-sigpdf", signed ? "pr-sigpdf-signed" : "pr-sigpdf-pending");

    const stageText = `Stage ${index + 1}${meta.stage ? ` · ${meta.stage}` : ""}`;
    const area = el(doc, "div", "pr-sigpdf-area");
    if (hasImage) {
      const img = el(doc, "img", "pr-sigimg");
      img.alt = `${meta.title || label || role} signature`;
      img.setAttribute("data-pdf-sig-role", role);
      img.src = dataUrl;
      area.appendChild(img);
    } else {
      area.appendChild(el(doc, "span", "pr-sigpdf-await", "Awaiting signature"));
    }

    card.replaceChildren(
      el(doc, "div", "pr-sigpdf-stage", stageText),
      el(doc, "div", "pr-sigpdf-title", meta.title || label || role.toUpperCase()),
      area,
      el(doc, "div", "pr-sigpdf-line"),
      el(doc, "div", "pr-sigpdf-name", signer || code || "—"),
      el(doc, "div", "pr-sigpdf-code", code ? `Emp. code ${code}` : "\u00a0"),
      el(
        doc,
        "div",
        signed ? "pr-sigpdf-when pr-sigpdf-when-ok" : "pr-sigpdf-when",
        signed ? `Signed ${signedAt}` : "Pending"
      )
    );
  });
  if (missing.length) {
    throw new Error(
      `PDF not created — signature missing for ${missing.map((r) => r.toUpperCase()).join(", ")}.`
    );
  }
}

/** Fit a decoded signature inside its box (explicit px; html2canvas ignores object-fit). */
function sizeSignatureImage(img) {
  const box = img.parentElement;
  const cs = box ? box.ownerDocument.defaultView.getComputedStyle(box) : null;
  const pad = cs ? parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) : 16;
  const maxW = Math.max(40, (box?.clientWidth || 200) - pad);
  const w = img.naturalWidth || 1;
  const h = img.naturalHeight || 1;
  const scale = Math.min(maxW / w, SIG_MAX_HEIGHT_PX / h);
  img.style.width = `${Math.max(1, Math.round(w * scale))}px`;
  img.style.height = `${Math.max(1, Math.round(h * scale))}px`;
  img.style.maxWidth = "none";
  img.style.maxHeight = "none";
  img.style.objectFit = "fill";
}

/** Mirror an input/textarea as a div so html2canvas paints full glyphs. */
function replaceControlWithTextDiv(el, multiline) {
  const doc = el.ownerDocument;
  const win = doc.defaultView;
  if (!win) return;
  const cs = win.getComputedStyle(el);
  const div = doc.createElement("div");
  div.textContent = el.value || "";
  const width = el.offsetWidth;
  const boxH = Math.max(el.offsetHeight, multiline ? el.scrollHeight : 0);
  div.style.boxSizing = "border-box";
  div.style.width = `${width}px`;
  div.style.margin = "0";
  div.style.padding = cs.padding;
  div.style.borderTop = cs.borderTop;
  div.style.borderRight = cs.borderRight;
  div.style.borderBottom = cs.borderBottom;
  div.style.borderLeft = cs.borderLeft;
  div.style.borderRadius = cs.borderRadius;
  div.style.background = cs.backgroundColor;
  div.style.color = cs.color;
  div.style.font = cs.font;
  div.style.letterSpacing = cs.letterSpacing;
  div.style.wordSpacing = cs.wordSpacing;
  div.style.textAlign = cs.textAlign;
  div.style.webkitFontSmoothing = "antialiased";
  if (multiline) {
    div.style.minHeight = `${boxH}px`;
    div.style.height = "auto";
    div.style.whiteSpace = "pre-wrap";
    div.style.wordBreak = "break-word";
    div.style.overflow = "visible";
    div.style.lineHeight = cs.lineHeight === "normal" ? "1.45" : cs.lineHeight;
  } else {
    div.style.minHeight = `${Math.max(boxH, 38)}px`;
    div.style.height = "auto";
    div.style.display = "block";
    div.style.whiteSpace = "normal";
    div.style.wordBreak = "break-word";
    div.style.overflow = "visible";
    div.style.lineHeight = "1.35";
    div.style.paddingTop = "8px";
    div.style.paddingBottom = "8px";
  }
  el.parentNode?.replaceChild(div, el);
}

/**
 * Unbreakable vertical ranges (CSS px from the top of `root`), innermost elements only.
 * @returns {{ top: number, bottom: number, keepWithNext: boolean }[]}
 */
export function measureAtoms(root) {
  const rootTop = root.getBoundingClientRect().top;
  const all = Array.from(root.querySelectorAll(ATOM_SELECTOR));
  const set = new Set(all);
  const atoms = [];
  for (const el of all) {
    // Innermost only: skip containers that hold another atom.
    let hasInner = false;
    for (const other of el.querySelectorAll(ATOM_SELECTOR)) {
      if (set.has(other)) {
        hasInner = true;
        break;
      }
    }
    if (hasInner) continue;
    const r = el.getBoundingClientRect();
    if (r.height < 1) continue;
    atoms.push({
      top: r.top - rootTop,
      bottom: r.bottom - rootTop,
      keepWithNext: el.matches(KEEP_WITH_NEXT_SELECTOR),
    });
  }
  atoms.sort((a, b) => a.top - b.top || a.bottom - b.bottom);
  return atoms;
}

/**
 * Page end positions. Each page breaks at the latest atom top that fits, is not inside
 * another atom, and does not separate a heading from what follows it. Only an atom
 * taller than a whole page is ever cut.
 * @param {{ top: number, bottom: number, keepWithNext: boolean }[]} atoms (same units as totalHeight)
 */
export function packPageEnds(atoms, totalHeight, pageHeight) {
  const candidates = [];
  for (let i = 0; i < atoms.length; i += 1) {
    const y = atoms[i].top;
    if (y <= 1) continue;
    const spanned = atoms.some((a) => a.top < y - 1 && a.bottom > y + 1);
    if (spanned) continue;
    // Atom placed right before this break (nearest earlier top) must not be a heading.
    let prev = null;
    for (let j = i - 1; j >= 0; j -= 1) {
      if (atoms[j].top < y - 1) {
        prev = atoms[j];
        break;
      }
    }
    if (prev?.keepWithNext) continue;
    if (!candidates.length || candidates[candidates.length - 1] < y - 1) candidates.push(y);
  }

  const ends = [];
  let start = 0;
  while (totalHeight - start > pageHeight + 1) {
    const limit = start + pageHeight;
    let best = -1;
    for (const y of candidates) {
      if (y > limit) break;
      if (y > start + 1) best = y;
    }
    const end = best > 0 ? best : limit;
    ends.push(end);
    start = end;
  }
  ends.push(totalHeight);
  return ends;
}

/**
 * @param {HTMLElement} node live appraisal sheet
 * @param {{
 *   marginMm?: number,
 *   signatureDataUrls?: Record<string, string>,
 *   requiredSignatureRoles?: string[],
 * }} [options]
 * @returns {Promise<Blob>}
 */
export async function exportNodeToPdfBlob(
  node,
  { marginMm = 10, signatureDataUrls = {}, requiredSignatureRoles = [] } = {}
) {
  if (!node) throw new Error("No document node to export.");
  const [{ default: html2canvas }, { jsPDF }] = await Promise.all([
    import("html2canvas"),
    import("jspdf"),
  ]);

  const copy = cloneSheetForPrint(node);
  copy.classList.add("pr-pdf-mode");
  copy.querySelectorAll(".pr-no-print").forEach((el) => el.remove());
  placeSignatures(copy, signatureDataUrls, requiredSignatureRoles);

  // Same ancestors as the live sheet so scoped styles apply; parked off-screen.
  const host = node.ownerDocument.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.style.cssText = `position:absolute;left:-100000px;top:0;width:${A4_CAPTURE_WIDTH_PX}px;pointer-events:none;`;
  host.appendChild(copy);
  (node.parentElement || node.ownerDocument.body).appendChild(host);

  try {
    copy.querySelectorAll(".pr-fld input").forEach((input) => replaceControlWithTextDiv(input, false));
    copy.querySelectorAll("textarea").forEach((ta) => replaceControlWithTextDiv(ta, true));

    // Every image must be real pixel data before capture.
    const imgs = Array.from(copy.querySelectorAll("img"));
    await Promise.all(
      imgs.map(async (img) => {
        const role = img.getAttribute("data-pdf-sig-role");
        const src = img.getAttribute("src") || "";
        if (src && !src.startsWith("data:")) {
          const dataUrl = await toDataUrl(src);
          if (dataUrl) img.src = dataUrl;
        }
        const ok = await waitForImage(img);
        if (!ok && role) {
          throw new Error(`PDF not created — the ${role.toUpperCase()} signature image could not be decoded.`);
        }
        if (!ok) img.remove();
      })
    );
    copy.querySelectorAll("img.pr-sigimg").forEach(sizeSignatureImage);
    // Let layout settle; rAF never fires in a background tab, so fall back to a timer.
    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      requestAnimationFrame(() => requestAnimationFrame(done));
      setTimeout(done, 120);
    });

    const captureWidth = Math.max(copy.offsetWidth, A4_CAPTURE_WIDTH_PX);
    const captureHeight = Math.ceil(Math.max(copy.scrollHeight, copy.offsetHeight));
    const atomsCss = measureAtoms(copy);

    const canvas = await html2canvas(copy, {
      scale: 2,
      useCORS: true,
      allowTaint: false,
      backgroundColor: "#ffffff",
      logging: false,
      width: captureWidth,
      height: captureHeight,
      windowWidth: captureWidth,
      scrollX: 0,
      scrollY: 0,
      imageTimeout: 15000,
      onclone: (clonedDoc) => forceLightThemeOnClone(clonedDoc),
    });

    const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    const pageW = pdf.internal.pageSize.getWidth();
    const pageH = pdf.internal.pageSize.getHeight();
    const contentW = pageW - marginMm * 2;
    const contentH = pageH - marginMm * 2;
    const pxPerMm = canvas.width / contentW;
    const pageSliceHpx = Math.floor(contentH * pxPerMm);
    const scaleY = canvas.height / captureHeight;

    const atoms = atomsCss.map((a) => ({ ...a, top: a.top * scaleY, bottom: a.bottom * scaleY }));
    const ends = packPageEnds(atoms, canvas.height, pageSliceHpx);

    let offsetY = 0;
    ends.forEach((rawEnd, pageIndex) => {
      const endY = Math.min(canvas.height, Math.max(Math.round(rawEnd), offsetY + 1));
      const sliceHpx = endY - offsetY;
      if (sliceHpx < 4 && pageIndex > 0) return; // no near-empty trailing page
      const pageCanvas = document.createElement("canvas");
      pageCanvas.width = canvas.width;
      pageCanvas.height = sliceHpx;
      const ctx = pageCanvas.getContext("2d");
      if (!ctx) throw new Error("Canvas is not supported on this device.");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, pageCanvas.width, pageCanvas.height);
      ctx.drawImage(canvas, 0, offsetY, canvas.width, sliceHpx, 0, 0, canvas.width, sliceHpx);
      if (pageIndex > 0) pdf.addPage();
      // Lossless (crisp text and signatures), deflate-compressed so the file stays small.
      pdf.addImage(
        pageCanvas.toDataURL("image/png"),
        "PNG",
        marginMm,
        marginMm,
        contentW,
        sliceHpx / pxPerMm,
        `page-${pageIndex + 1}`,
        "FAST"
      );
      offsetY = endY;
    });

    return pdf.output("blob");
  } finally {
    host.remove();
  }
}

export function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
