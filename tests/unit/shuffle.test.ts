import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/engine/rng';
import { History, Shuffle } from '../../src/show/shuffle';
import { SCENE_IDS } from '../../src/types';

describe('Shuffle', () => {
  it('shows every scene once per bag and never the same one twice in a row', () => {
    const shuffle = new Shuffle(SCENE_IDS, new Rng(7));
    let last: string | null = null;
    let bag = new Set<string>();
    for (let i = 0; i < 10_000; i++) {
      const id = shuffle.next();
      expect(id).not.toBe(last);
      expect(bag.has(id!)).toBe(false);
      bag.add(id!);
      if (bag.size === SCENE_IDS.length) bag = new Set();
      last = id;
    }
  });

  it('never draws the scene on screen, even after abandoned draws', () => {
    const shuffle = new Shuffle(['protein', 'dna', 'cell'], new Rng(3));
    shuffle.played('dna');
    for (let i = 0; i < 200; i++) expect(shuffle.next()).not.toBe('dna');
  });

  it('repeats a lone scene and draws nothing from an empty list', () => {
    const shuffle = new Shuffle(['cell'], new Rng(1));
    shuffle.played('cell');
    expect([shuffle.next(), shuffle.next()]).toEqual(['cell', 'cell']);
    shuffle.setItems([]);
    expect(shuffle.next()).toBeNull();
  });

  it('stops drawing a scene once it is removed', () => {
    const shuffle = new Shuffle(SCENE_IDS, new Rng(5));
    shuffle.next();
    shuffle.setItems(['protein', 'dna', 'cell']);
    const seen = new Set(Array.from({ length: 60 }, () => shuffle.next()));
    expect([...seen].toSorted()).toEqual(['cell', 'dna', 'protein']);
  });
});

describe('History', () => {
  it('keeps the latest 24 and steps back through them', () => {
    const history = new History();
    for (let seed = 0; seed < 30; seed++) history.push({ id: 'dna', seed });
    expect(history.back(1)?.seed).toBe(29);
    expect(history.back(24)?.seed).toBe(6);
    expect(history.back(25)).toBeUndefined();
    history.drop(2);
    expect(history.back(1)?.seed).toBe(27);
  });
});
