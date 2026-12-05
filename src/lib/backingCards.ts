// "Backing cards": a second, through-the-backing cut that frees each sticker on its own rounded
// rectangle of backing, so it can be sold individually in an envelope. The kiss cut around the
// artwork still happens first; these rectangles are cut last, at higher pressure and depth.
//
// A card either fits its sticker (the sticker's box plus a border, optionally squared up) or has a
// fixed size with the sticker centred on it. A card may have a semicircular peel notch cut into
// one edge; it only touches the card's outline, never the kiss cut around the artwork.

import type { Contour } from "./geometry";
import type { KeepoutRect } from "./sheet";

export const DEFAULT_CARD_BORDER_MM = 3;
/** Gentle starting blade settings for the through-cut: raise them on a scrap sheet until the card drops out. */
export const DEFAULT_CARD_CUT = { pressure: 12, depth: 4, passes: 2 };
export const DEFAULT_CARD_RADIUS_MM = 3;
/** Smallest backing left around a sticker on a fixed-size card; a bigger sticker enlarges the card. */
export const CARD_MIN_BORDER_MM = 2;
/** Biggest peel notch, and the backing left between its deepest point and the sticker's box. */
export const NOTCH_MAX_RADIUS_MM = 4;
const NOTCH_CLEARANCE_MM = 1;
const NOTCH_MIN_RADIUS_MM = 1.5;
/** 2.5 x 3.5 in, the usual trading-card size. */
export const DEFAULT_FIXED_CARD_MM = { w: 63.5, h: 88.9 };

/** Points per rounded corner and per notch. */
const CORNER_STEPS = 6;
const NOTCH_STEPS = 10;

const f = (n: number) => n.toFixed(3);

export type CardMode = "fit" | "fixed";
export type Side = "top" | "right" | "bottom" | "left";

export interface CardOptions {
  mode: CardMode;
  borderMm: number; // fit mode: backing around the sticker
  square: boolean; // fit mode: make the card as wide as it is tall
  fixedWmm: number; // fixed mode: the card's size (turned to match the sticker's orientation)
  fixedHmm: number;
}

/** A sticker's box and the card around it, both in sheet millimetres as placed (after any quarter turn). */
export interface CardSpec {
  sticker: KeepoutRect;
  card: KeepoutRect;
}

/** The card's width and height for a sticker of the given placed size, before it is positioned. */
export function cardSize(stickerW: number, stickerH: number, o: CardOptions): { w: number; h: number } {
  if (o.mode === "fit") {
    if (o.square) {
      const s = Math.max(stickerW, stickerH) + 2 * o.borderMm;
      return { w: s, h: s };
    }
    return { w: stickerW + 2 * o.borderMm, h: stickerH + 2 * o.borderMm };
  }
  // Fixed: the long side follows the sticker's long side, and a card never gets smaller than the sticker plus a minimum border.
  const long = Math.max(o.fixedWmm, o.fixedHmm);
  const short = Math.min(o.fixedWmm, o.fixedHmm);
  const landscape = stickerW > stickerH;
  const w = landscape ? long : short;
  const h = landscape ? short : long;
  return { w: Math.max(w, stickerW + 2 * CARD_MIN_BORDER_MM), h: Math.max(h, stickerH + 2 * CARD_MIN_BORDER_MM) };
}

/** True when a fixed-size card had to be made bigger to hold its sticker. */
export function cardWasEnlarged(stickerW: number, stickerH: number, o: CardOptions): boolean {
  if (o.mode !== "fixed") return false;
  const long = Math.max(o.fixedWmm, o.fixedHmm);
  const short = Math.min(o.fixedWmm, o.fixedHmm);
  const landscape = stickerW > stickerH;
  return (landscape ? long : short) < stickerW + 2 * CARD_MIN_BORDER_MM || (landscape ? short : long) < stickerH + 2 * CARD_MIN_BORDER_MM;
}

/** The card centred on a sticker whose top-left (as placed) is at x, y. */
export function cardSpec(x: number, y: number, stickerW: number, stickerH: number, o: CardOptions): CardSpec {
  const { w, h } = cardSize(stickerW, stickerH, o);
  return {
    sticker: { x, y, w: stickerW, h: stickerH },
    card: { x: x - (w - stickerW) / 2, y: y - (h - stickerH) / 2, w, h },
  };
}

export interface Notch {
  side: Side;
  radiusMm: number;
}

/**
 * The peel notch for a card: on the side with the most backing between the sticker and the card
 * edge (ties go to the top), as deep as that backing allows. Null when there's no room for one.
 */
export function notchFor({ sticker, card }: CardSpec): Notch | null {
  const room: [Side, number][] = [
    ["top", sticker.y - card.y],
    ["right", card.x + card.w - (sticker.x + sticker.w)],
    ["bottom", card.y + card.h - (sticker.y + sticker.h)],
    ["left", sticker.x - card.x],
  ];
  let best = room[0];
  for (const r of room) if (r[1] > best[1] + 1e-6) best = r;
  const [side, margin] = best;
  const edge = side === "top" || side === "bottom" ? card.w : card.h;
  const radius = Math.min(NOTCH_MAX_RADIUS_MM, margin - NOTCH_CLEARANCE_MM, edge / 4);
  return radius >= NOTCH_MIN_RADIUS_MM ? { side, radiusMm: radius } : null;
}

/** Closed outline of a rectangle with rounded corners and an optional peel notch, without a repeated first point. */
export function roundedRectContour(rect: KeepoutRect, radiusMm: number, notch: Notch | null = null): Contour {
  const r = Math.max(0, Math.min(radiusMm, rect.w / 2, rect.h / 2));
  const { x, y, w, h } = rect;
  if (r < 1e-6 && !notch) {
    return [
      [x, y],
      [x + w, y],
      [x + w, y + h],
      [x, y + h],
    ];
  }
  // Corners in drawing order with the edge that follows each: its midpoint, direction of travel and inward normal.
  const corners: { cx: number; cy: number; start: number; side: Side; mid: [number, number]; dir: [number, number]; inward: [number, number] }[] = [
    { cx: x + w - r, cy: y + r, start: -Math.PI / 2, side: "right", mid: [x + w, y + h / 2], dir: [0, 1], inward: [-1, 0] },
    { cx: x + w - r, cy: y + h - r, start: 0, side: "bottom", mid: [x + w / 2, y + h], dir: [-1, 0], inward: [0, -1] },
    { cx: x + r, cy: y + h - r, start: Math.PI / 2, side: "left", mid: [x, y + h / 2], dir: [0, -1], inward: [1, 0] },
    { cx: x + r, cy: y + r, start: Math.PI, side: "top", mid: [x + w / 2, y], dir: [1, 0], inward: [0, 1] },
  ];
  const out: Contour = [];
  for (const c of corners) {
    if (r >= 1e-6) {
      for (let i = 0; i <= CORNER_STEPS; i++) {
        const a = c.start + ((Math.PI / 2) * i) / CORNER_STEPS;
        out.push([c.cx + r * Math.cos(a), c.cy + r * Math.sin(a)]);
      }
    } else {
      out.push([c.cx, c.cy]);
    }
    if (notch && notch.side === c.side) {
      const n = notch.radiusMm;
      for (let i = 0; i <= NOTCH_STEPS; i++) {
        const t = -Math.PI / 2 + (Math.PI * i) / NOTCH_STEPS;
        const along = n * Math.sin(t);
        const into = n * Math.cos(t);
        out.push([c.mid[0] + c.dir[0] * along + c.inward[0] * into, c.mid[1] + c.dir[1] * along + c.inward[1] * into]);
      }
    }
  }
  return out;
}

/** The cut outline of one card. */
export function cardContour(spec: CardSpec, cornerRadiusMm: number, withNotch: boolean): Contour {
  return roundedRectContour(spec.card, cornerRadiusMm, withNotch ? notchFor(spec) : null);
}

/** Dashed outlines of the cards, drawn on screen only (never printed). */
export function cardsOverlaySVG(specs: CardSpec[], cornerRadiusMm: number, withNotch: boolean): string {
  if (specs.length === 0) return "";
  const paths = specs.map((s) => {
    const pts = cardContour(s, cornerRadiusMm, withNotch);
    const d = pts.map((p, i) => `${i === 0 ? "M" : "L"}${f(p[0])},${f(p[1])}`).join(" ") + " Z";
    return `<path d="${d}" fill="none" class="card-outline" stroke-width="0.4" stroke-dasharray="1.5 1"/>`;
  });
  return `<g id="backingCards" pointer-events="none" aria-hidden="true">${paths.join("")}</g>`;
}
