// On-screen-only overlay that shades the parts of the sheet stickers can't use: the band along
// every page edge (the packing margin) and the clear squares around each registration mark.
// It's added to the screen SVG only — never to print, SVG/PDF export or the cutter job.

import type { KeepoutRect } from "./sheet";

const f = (n: number) => n.toFixed(3);

/**
 * @param edgeMarginMm the clear band along each page edge (packingMarginMm() in main.ts)
 * @param markZones the corner squares the registration marks need (getRegmarkKeepoutRects())
 */
export function noCutZonesSVG(sheetWidthMm: number, sheetHeightMm: number, edgeMarginMm: number, markZones: KeepoutRect[]): string {
  const w = sheetWidthMm;
  const h = sheetHeightMm;
  const m = Math.max(0, Math.min(edgeMarginMm, w / 2, h / 2));
  const parts: string[] = [
    `<g id="noCutZones" pointer-events="none" aria-hidden="true">`,
    `<defs><pattern id="noCutHatch" width="3" height="3" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">`,
    `<rect width="3" height="3" class="nocut-fill"/><line x1="0" y1="0" x2="0" y2="3" class="nocut-hatch" stroke-width="0.8"/>`,
    `</pattern></defs>`,
  ];
  if (m > 0) {
    // Outer page rectangle minus the usable inner one, filled even-odd: a frame of width m.
    const outer = `M0,0 H${f(w)} V${f(h)} H0 Z`;
    const inner = `M${f(m)},${f(m)} V${f(h - m)} H${f(w - m)} V${f(m)} Z`;
    parts.push(`<path d="${outer} ${inner}" fill="url(#noCutHatch)" fill-rule="evenodd"/>`);
    parts.push(`<rect x="${f(m)}" y="${f(m)}" width="${f(w - 2 * m)}" height="${f(h - 2 * m)}" fill="none" class="nocut-edge" stroke-width="0.4" stroke-dasharray="2 1.5"/>`);
  }
  for (const r of markZones) {
    parts.push(`<rect x="${f(r.x)}" y="${f(r.y)}" width="${f(r.w)}" height="${f(r.h)}" fill="url(#noCutHatch)" class="nocut-edge" stroke-width="0.4"/>`);
  }
  parts.push(`</g>`);
  return parts.join("");
}

export type RangeProblem = "off_sheet" | "edge" | "mark";

/** A hair of slack so a sticker packed exactly on the margin line isn't flagged by rounding. */
const TOLERANCE_MM = 0.05;

/**
 * For each sticker's bounding box: why it's outside the area that can be cut, or null when it's
 * fine. The area is the same one the overlay shades, so "red on screen" and "blocked" always agree.
 */
export function findRangeProblems(
  rects: KeepoutRect[],
  sheetWidthMm: number,
  sheetHeightMm: number,
  edgeMarginMm: number,
  markZones: KeepoutRect[]
): (RangeProblem | null)[] {
  const t = TOLERANCE_MM;
  const overlaps = (a: KeepoutRect, b: KeepoutRect) => a.x < b.x + b.w - t && b.x < a.x + a.w - t && a.y < b.y + b.h - t && b.y < a.y + a.h - t;
  return rects.map((r) => {
    if (r.x < -t || r.y < -t || r.x + r.w > sheetWidthMm + t || r.y + r.h > sheetHeightMm + t) return "off_sheet";
    if (markZones.some((z) => overlaps(r, z))) return "mark";
    const m = edgeMarginMm;
    if (r.x < m - t || r.y < m - t || r.x + r.w > sheetWidthMm - m + t || r.y + r.h > sheetHeightMm - m + t) return "edge";
    return null;
  });
}

/** Red dashed boxes around the stickers that are out of range (screen only). */
export function rangeProblemsSVG(rects: KeepoutRect[], problems: (RangeProblem | null)[]): string {
  const boxes = rects
    .filter((_, i) => problems[i])
    .map((r) => `<rect x="${f(r.x - 1)}" y="${f(r.y - 1)}" width="${f(r.w + 2)}" height="${f(r.h + 2)}" fill="none" class="out-of-range" stroke-width="0.8" stroke-dasharray="3 1.5" rx="1"/>`);
  return boxes.length ? `<g id="outOfRange" pointer-events="none" aria-hidden="true">${boxes.join("")}</g>` : "";
}

/** One short line for the summary bar, e.g. "2 stickers outside the cutting area (in red)". */
export function rangeProblemsText(problems: (RangeProblem | null)[]): string {
  const n = problems.filter(Boolean).length;
  if (n === 0) return "";
  const what = n === 1 ? "1 sticker is" : `${n} stickers are`;
  return `⚠ ${what} outside the cutting area (outlined in red) — drag inside the clear area or make smaller`;
}

/** Adds the overlay as the last thing inside a sheet SVG, so it sits on top of the artwork. */
export function withNoCutZones(sheetSvg: string, overlay: string): string {
  const end = sheetSvg.lastIndexOf("</svg>");
  return end < 0 ? sheetSvg : sheetSvg.slice(0, end) + overlay + sheetSvg.slice(end);
}
