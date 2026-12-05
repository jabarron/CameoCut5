import { afterEach, describe, expect, it, vi } from "vitest";
import { createAutosaver, type SaveState } from "./autosave";

afterEach(() => vi.useRealTimers());

function setup() {
  let value = "a";
  const saved: string[] = [];
  const states: SaveState[] = [];
  let release: (() => void) | null = null;
  let hold = false;
  const saver = createAutosaver(
    () => value,
    () =>
      new Promise<void>((resolve) => {
        saved.push(value);
        if (hold) release = resolve;
        else resolve();
      }),
    50,
    undefined,
    (s) => states.push(s)
  );
  return {
    saver,
    saved,
    states,
    set: (v: string) => (value = v),
    holdSaves: () => (hold = true),
    finishSave: () => release?.(),
  };
}

describe("autosaver", () => {
  it("saves once things go quiet, and says when the sheet is kept", async () => {
    vi.useFakeTimers();
    const t = setup();
    t.saver.enable("a");
    t.set("b");
    for (let i = 0; i < 5; i++) {
      t.saver.schedule();
      await vi.advanceTimersByTimeAsync(10);
    }
    expect(t.saved).toEqual([]);
    expect(t.saver.unsaved()).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(t.saved).toEqual(["b"]);
    expect(t.saver.unsaved()).toBe(false);
    expect(t.states.at(-1)).toBe("saved");
  });

  it("doesn't save when only the view changed", async () => {
    vi.useFakeTimers();
    const t = setup();
    t.saver.enable("a");
    t.saver.schedule();
    await vi.advanceTimersByTimeAsync(100);
    expect(t.saved).toEqual([]);
    expect(t.saver.unsaved()).toBe(false);
  });

  it("flush saves at once, without waiting", async () => {
    vi.useFakeTimers();
    const t = setup();
    t.saver.enable("a");
    t.set("b");
    t.saver.schedule();
    t.saver.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.saved).toEqual(["b"]);
  });

  it("keeps a change made during a save and saves it next", async () => {
    vi.useFakeTimers();
    const t = setup();
    t.saver.enable("a");
    t.holdSaves();
    t.set("b");
    t.saver.schedule();
    await vi.advanceTimersByTimeAsync(60);
    expect(t.saved).toEqual(["b"]);
    expect(t.saver.unsaved()).toBe(true); // still saving
    t.set("c");
    t.saver.schedule();
    t.finishSave();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.saver.unsaved()).toBe(true); // "c" isn't kept yet
    await vi.advanceTimersByTimeAsync(120);
    t.finishSave();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.saved).toEqual(["b", "c"]);
    expect(t.saver.unsaved()).toBe(false);
  });

  it("reports a failed save", async () => {
    vi.useFakeTimers();
    const states: SaveState[] = [];
    let value = "a";
    const saver = createAutosaver(() => value, () => Promise.reject(new Error("full")), 50, () => undefined, (s) => states.push(s));
    saver.enable("a");
    value = "b";
    saver.schedule();
    await vi.advanceTimersByTimeAsync(100);
    expect(states.at(-1)).toBe("error");
    expect(saver.unsaved()).toBe(true);
  });
});
