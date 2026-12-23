import { expect, test } from 'vitest';
import { Track } from '../../src/engine/track';

test('disposes newest first, and only once', () => {
  const log: string[] = [];
  const track = new Track();
  track.add({ dispose: () => log.push('a') });
  track.add({ dispose: () => log.push('b') });
  track.disposeAll();
  track.disposeAll();
  expect(log).toEqual(['b', 'a']);
});
