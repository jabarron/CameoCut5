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

/** Adds the overlay as the last thing inside a sheet SVG, so it sits on top of the artwork. */
export function withNoCutZones(sheetSvg: string, overlay: string): string {
  const end = sheetSvg.lastIndexOf("</svg>");
  return end < 0 ? sheetSvg : sheetSvg.slice(0, end) + overlay + sheetSvg.slice(end);
}
