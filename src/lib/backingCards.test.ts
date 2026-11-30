import { describe, expect, it } from "vitest";
import { cardSize, cardSpec, cardWasEnlarged, notchFor, roundedRectContour, type CardOptions } from "./backingCards";
import { boundingBox } from "./geometry";

const fit: CardOptions = { mode: "fit", borderMm: 3, square: false, fixedWmm: 63.5, fixedHmm: 88.9 };
const fixed: CardOptions = { ...fit, mode: "fixed" };

describe("backing cards", () => {
  it("fit mode grows the sticker's box by the border on every side", () => {
    expect(cardSize(50, 40, fit)).toEqual({ w: 56, h: 46 });
    const s = cardSpec(20, 30, 50, 40, fit);
    expect(s.card).toEqual({ x: 17, y: 27, w: 56, h: 46 });
  });

  it("fit mode can make the card square", () => {
    expect(cardSize(50, 40, { ...fit, square: true })).toEqual({ w: 56, h: 56 });
  });

  it("fixed mode follows the sticker's orientation and centres it", () => {
    expect(cardSize(30, 50, fixed)).toEqual({ w: 63.5, h: 88.9 }); // portrait sticker, portrait card
    const wide = cardSize(50, 30, fixed);
    expect(wide.w).toBeCloseTo(88.9);
    expect(wide.h).toBeCloseTo(63.5);
    const s = cardSpec(10, 10, 30, 50, fixed);
    expect(s.card.x + s.card.w / 2).toBeCloseTo(25);
    expect(s.card.y + s.card.h / 2).toBeCloseTo(35);
  });

  it("fixed mode enlarges the card for a sticker that doesn't fit", () => {
    expect(cardWasEnlarged(60, 80, fixed)).toBe(true);
    expect(cardSize(60, 80, fixed).w).toBe(64);
    expect(cardWasEnlarged(40, 60, fixed)).toBe(false);
  });

  it("draws a rounded rectangle that fills exactly its box", () => {
    const b = boundingBox([roundedRectContour({ x: 10, y: 10, w: 40, h: 30 }, 3)]);
    expect([b.minX, b.minY, b.maxX, b.maxY].map((n) => Math.round(n * 1000) / 1000)).toEqual([10, 10, 50, 40]);
  });

  it("falls back to a plain rectangle with radius 0 and clamps big radii", () => {
    expect(roundedRectContour({ x: 0, y: 0, w: 10, h: 10 }, 0)).toHaveLength(4);
    const b = boundingBox([roundedRectContour({ x: 0, y: 0, w: 10, h: 6 }, 99)]);
    expect(b.maxX).toBeCloseTo(10);
    expect(b.maxY).toBeCloseTo(6);
  });

  it("puts the peel notch on the side with the most backing, top on a tie, and never nearer than 1 mm to the sticker", () => {
    const even = cardSpec(0, 0, 50, 40, { ...fit, borderMm: 5 });
    expect(notchFor(even)).toEqual({ side: "top", radiusMm: 4 });
    const tight = cardSpec(0, 0, 50, 40, fit); // 3 mm border: 2 mm deep
    expect(notchFor(tight)?.radiusMm).toBeCloseTo(2);
    const roomy = cardSpec(0, 0, 30, 30, fixed); // card is much taller than the sticker
    expect(notchFor(roomy)?.side).toBe("top");
    expect(notchFor(cardSpec(0, 0, 50, 40, { ...fit, borderMm: 2 }))).toBeNull(); // 1 mm of room is too little
  });

  it("the notch indents the outline and leaves the sticker's side of it alone", () => {
    const s = cardSpec(10, 10, 50, 40, { ...fit, borderMm: 5 });
    const plain = boundingBox([roundedRectContour(s.card, 3)]);
    const withNotch = roundedRectContour(s.card, 3, notchFor(s));
    // the top edge midpoint is pulled down by the notch radius
    const mid = withNotch.filter(([px]) => Math.abs(px - (s.card.x + s.card.w / 2)) < 0.01).map(([, py]) => py);
    expect(Math.max(...mid)).toBeCloseTo(plain.minY + 4, 1);
  });
});
