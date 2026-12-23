import { expect, test } from 'vitest';
import { Governor } from '../../src/engine/governor';

const FRAME = 1000 / 60;

/** Feeds `seconds` of a constant load and returns the changes with their times. */
function run(governor: Governor, gpuMs: number | null, seconds: number, start = 0, frameMs = FRAME) {
  const changes: { at: number; tier: string; scale: number }[] = [];
  for (let t = start; t < start + seconds * 1000; t += FRAME) {
    const change = governor.sample(gpuMs, frameMs, t);
    if (change) changes.push({ at: t, ...change });
  }
  return changes;
}

test('one slow window is not enough, two are', () => {
  const governor = new Governor();
  expect(run(governor, 18, 1.01)).toEqual([]);
  expect(run(governor, 18, 1.01, 1010)).toMatchObject([{ tier: 'high', scale: 0.85 }]);
});

test('waits for the cooldown between changes', () => {
  const changes = run(new Governor(), 30, 60);
  expect(changes.length).toBeGreaterThan(1);
  for (let i = 1; i < changes.length; i++) {
    expect(changes[i]!.at - changes[i - 1]!.at).toBeGreaterThanOrEqual(20_000);
  }
});

test('a steady 13 ms load changes nothing', () => {
  expect(run(new Governor(), 13, 600)).toEqual([]);
});

test('drops the tier only after the render scale, and stops at the bottom', () => {
  const changes = run(new Governor(), 40, 300);
  expect(changes.map((c) => `${c.tier} ${c.scale}`)).toEqual([
    'high 0.85',
    'high 0.7',
    'high 0.6',
    'medium 0.6',
    'low 0.6',
  ]);
});

test('does not climb back to a level that was just too slow', () => {
  const governor = new Governor();
  run(governor, 18, 3);
  expect(governor.level.scale).toBe(0.85);
  expect(run(governor, 5, 150, 3000)).toEqual([]);
});

test('without a GPU timer, capped frames are not slow but 50 ms frames are', () => {
  expect(run(new Governor(), null, 60, 0, 40)).toEqual([]);
  expect(run(new Governor(), null, 3, 0, 50)).toHaveLength(1);
});

test('automatic quality never climbs above high, however light the load', () => {
  expect(run(new Governor(), 2, 600)).toEqual([]);
});
