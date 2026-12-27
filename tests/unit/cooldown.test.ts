import { describe, it, expect } from "vitest";
import { CooldownCache } from "../../src/cache/cooldownCache.js";

function fakeClock(start = 1_000_000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

describe("CooldownCache", () => {
  it("marks failure and expires after the cooldown window", () => {
    const clock = fakeClock();
    const cache = new CooldownCache(600_000, clock.now);
    cache.markFailed("m1");
    expect(cache.isCooling("m1")).toBe(true);
    expect(cache.remainingMs("m1")).toBe(600_000);
    clock.advance(599_999);
    expect(cache.isCooling("m1")).toBe(true);
    clock.advance(1);
    expect(cache.isCooling("m1")).toBe(false);
    expect(cache.remainingMs("m1")).toBe(0);
  });

  it("markFailed re-enters the window (sliding)", () => {
    const clock = fakeClock();
    const cache = new CooldownCache(600_000, clock.now);
    cache.markFailed("m1");
    clock.advance(500_000);
    cache.markFailed("m1");
    expect(cache.remainingMs("m1")).toBe(600_000);
  });

  it("markSuccess clears the cooldown", () => {
    const cache = new CooldownCache(600_000);
    cache.markFailed("m1");
    cache.markSuccess("m1");
    expect(cache.isCooling("m1")).toBe(false);
  });

  it("is disabled entirely when cooldownMs is 0", () => {
    const cache = new CooldownCache(0);
    cache.markFailed("m1");
    expect(cache.isCooling("m1")).toBe(false);
    expect(cache.remainingMs("m1")).toBe(0);
    expect(cache.filterFree([{ id: "m1" }])).toEqual([{ id: "m1" }]);
    expect(cache.size).toBe(0);
  });

  it("size counts cooling models and prunes expired ones", () => {
    const clock = fakeClock();
    const cache = new CooldownCache(600_000, clock.now);
    cache.markFailed("m1");
    cache.markFailed("m2");
    cache.markFailed("m3");
    cache.markSuccess("m3");
    expect(cache.size).toBe(2);
    clock.advance(600_000);
    expect(cache.size).toBe(0);
  });

  describe("filterFree", () => {
    const models = [{ id: "m1" }, { id: "m2" }, { id: "m3" }];

    it("returns everything when nothing is cooling", () => {
      const cache = new CooldownCache(600_000);
      expect(cache.filterFree(models)).toEqual(models);
    });

    it("filters out cooling models", () => {
      const cache = new CooldownCache(600_000);
      cache.markFailed("m2");
      expect(cache.filterFree(models)).toEqual([{ id: "m1" }, { id: "m3" }]);
    });

    it("when all are cooling, returns the least-cooled model", () => {
      const clock = fakeClock();
      const cache = new CooldownCache(600_000, clock.now);
      cache.markFailed("m2");
      clock.advance(1000);
      cache.markFailed("m3");
      clock.advance(1000);
      cache.markFailed("m1"); // marked last → most remaining
      // m2 unblocks first (marked earliest)
      expect(cache.filterFree(models)).toEqual([{ id: "m2" }]);
    });

    it("returns an empty list for empty input", () => {
      const cache = new CooldownCache(600_000);
      expect(cache.filterFree([])).toEqual([]);
    });
  });
});
