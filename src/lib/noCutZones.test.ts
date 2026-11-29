import { describe, expect, it } from "vitest";
import { findRangeProblems, noCutZonesSVG, rangeProblemsSVG, rangeProblemsText, withNoCutZones } from "./noCutZones";
import { getRegmarkKeepoutRects } from "./regmarks";

describe("no-cut zone overlay", () => {
  it("shades the edge band and one square per registration mark", () => {
    const svg = noCutZonesSVG(215.9, 279.4, 12, getRegmarkKeepoutRects(215.9, 279.4, false));
    expect(svg).toContain('fill-rule="evenodd"');
    expect(svg.match(/<rect x="[^"]+" y="[^"]+" width="30\.000" height="30\.000"/g)).toHaveLength(3);
    expect(svg).toContain('pointer-events="none"');
  });

  it("adds a fourth corner for four-corner marks", () => {
    const svg = noCutZonesSVG(215.9, 279.4, 12, getRegmarkKeepoutRects(215.9, 279.4, true));
    expect(svg.match(/width="30\.000" height="30\.000"/g)).toHaveLength(4);
  });

  it("is inserted inside the sheet SVG, before its closing tag", () => {
    const out = withNoCutZones("<svg><g id=\"print\"/></svg>", "<g id=\"noCutZones\"/>");
    expect(out).toBe("<svg><g id=\"print\"/><g id=\"noCutZones\"/></svg>");
  });
});

describe("range check", () => {
  const W = 215.9;
  const H = 279.4;
  const marks = getRegmarkKeepoutRects(W, H, false);
  const check = (x: number, y: number, w = 40, h = 40) => findRangeProblems([{ x, y, w, h }], W, H, 12, marks)[0];

  it("passes a sticker inside the clear area, even exactly on the margin line", () => {
    expect(check(100, 100)).toBeNull();
    expect(check(30, 12)).toBeNull();
  });

  it("flags stickers in the edge band, on a mark, or off the sheet", () => {
    expect(check(100, 5)).toBe("edge");
    expect(check(15, 15)).toBe("mark");
    expect(check(W - 20, 100)).toBe("off_sheet");
  });

  it("says how many are out of range, and outlines only those", () => {
    const rects = [
      { x: 100, y: 100, w: 40, h: 40 },
      { x: 100, y: 5, w: 40, h: 40 },
    ];
    const problems = findRangeProblems(rects, W, H, 12, marks);
    expect(rangeProblemsText(problems)).toContain("1 sticker is outside");
    expect(rangeProblemsSVG(rects, problems).match(/class="out-of-range"/g)).toHaveLength(1);
    expect(rangeProblemsText([null, null])).toBe("");
  });
});
