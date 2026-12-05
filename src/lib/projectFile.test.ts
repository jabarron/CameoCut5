import { describe, expect, it } from "vitest";
import { decodeProject, encodeProject, projectFromText, projectToText } from "./projectFile";

describe("project file", () => {
  const project = { app: "CameoCut5", v: 1, mask: { data: new Uint8Array([0, 1, 1, 0, 255]), width: 5 }, list: [{ name: "a" }] };

  it("keeps byte arrays through JSON", () => {
    const back = projectFromText(projectToText(project)) as typeof project;
    expect(back.mask.data).toBeInstanceOf(Uint8Array);
    expect([...back.mask.data]).toEqual([0, 1, 1, 0, 255]);
    expect(back.list).toEqual([{ name: "a" }]);
  });

  it("round-trips compressed, and still opens plain JSON", async () => {
    const blob = await encodeProject(project);
    const back = (await decodeProject(new Uint8Array(await blob.arrayBuffer()))) as typeof project;
    expect([...back.mask.data]).toEqual([0, 1, 1, 0, 255]);
    const plain = (await decodeProject(new TextEncoder().encode(projectToText(project)))) as typeof project;
    expect(plain.mask.width).toBe(5);
  });

  it("handles a large mask", () => {
    const big = new Uint8Array(300_000).map((_, i) => i % 251);
    const back = projectFromText(projectToText({ big })) as { big: Uint8Array };
    expect(back.big.length).toBe(300_000);
    expect(back.big[299_999]).toBe(299_999 % 251);
  });
});
