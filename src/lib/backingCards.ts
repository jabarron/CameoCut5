// "Backing cards": a second, through-the-backing cut that frees each sticker on its own rounded
// rectangle of backing, so it can be sold individually in an envelope. The kiss cut around the
// artwork still happens first; these rectangles are cut last, at higher pressure and depth.

import type { Contour } from "./geometry";
import type { KeepoutRect } from "./sheet";

export const DEFAULT_CARD_BORDER_MM = 3;
export const DEFAULT_CARD_RADIUS_MM = 3;
/** Backing left between two neighbouring cards, so their cut lines never lie on top of each other. */
export const CARD_SPACING_MM = 1;
/** Points per rounded corner. */
const CORNER_STEPS = 6;

const f = (n: number) => n.toFixed(3);

/** A sticker's bounding box grown by the card border on every side. */
export function cardRect(sticker: KeepoutRect, borderMm: number): KeepoutRect {
  return { x: sticker.x - borderMm, y: sticker.y - borderMm, w: sticker.w + 2 * borderMm, h: sticker.h + 2 * borderMm };
}

/** Closed outline of a rectangle with rounded corners (clockwise on screen), without a repeated first point. */
export function roundedRectContour(rect: KeepoutRect, radiusMm: number): Contour {
  const r = Math.max(0, Math.min(radiusMm, rect.w / 2, rect.h / 2));
  const { x, y, w, h } = rect;
  if (r < 1e-6) {
    return [
      [x, y],
      [x + w, y],
      [x + w, y + h],
      [x, y + h],
    ];
  }
  const out: Contour = [];
  // Corner centres in drawing order, each with the angle its quarter turn starts at.
  const corners: [number, number, number][] = [
    [x + w - r, y + r, -Math.PI / 2], // top right
    [x + w - r, y + h - r, 0], // bottom right
    [x + r, y + h - r, Math.PI / 2], // bottom left
    [x + r, y + r, Math.PI], // top left
  ];
  for (const [cx, cy, start] of corners) {
    for (let i = 0; i <= CORNER_STEPS; i++) {
      const a = start + ((Math.PI / 2) * i) / CORNER_STEPS;
      out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
  }
  return out;
}

/** Smallest gap between neighbouring stickers that leaves room for both their cards. */
export function minGapForCards(borderMm: number): number {
  return 2 * borderMm + CARD_SPACING_MM;
}

/** Dashed outlines of the cards, drawn on screen only (never printed or cut by this route). */
export function cardsOverlaySVG(stickers: KeepoutRect[], borderMm: number, radiusMm: number): string {
  if (stickers.length === 0) return "";
  const rects = stickers.map((s) => {
    const c = cardRect(s, borderMm);
    return `<rect x="${f(c.x)}" y="${f(c.y)}" width="${f(c.w)}" height="${f(c.h)}" rx="${f(radiusMm)}" fill="none" class="card-outline" stroke-width="0.4" stroke-dasharray="1.5 1"/>`;
  });
  return `<g id="backingCards" pointer-events="none" aria-hidden="true">${rects.join("")}</g>`;
}
