import type { Rng } from '../engine/rng';
import type { SceneId } from '../types';

/** Draws every scene once, in random order, before any scene returns. */
export class Shuffle {
  #items: readonly SceneId[];
  #rng: Rng;
  #bag: SceneId[] = [];
  #drawn: SceneId | null = null;
  #onScreen: SceneId | null = null;

  constructor(items: readonly SceneId[], rng: Rng) {
    this.#items = [...items];
    this.#rng = rng;
  }

  /** Replaces the scenes to draw from. */
  setItems(items: readonly SceneId[]): void {
    this.#items = [...items];
    this.#bag = this.#bag.filter((id) => items.includes(id));
  }

  /** Records what is on screen, however it was chosen, so it does not come up again soon. */
  played(id: SceneId): void {
    this.#onScreen = id;
    this.#bag = this.#bag.filter((other) => other !== id);
  }

  /** The next scene, or null when there are none. */
  next(): SceneId | null {
    const id = this.#take() ?? this.#refill();
    this.#drawn = id;
    return id;
  }

  #refill(): SceneId | null {
    this.#bag = this.#rng.shuffle([...this.#items]);
    // A lone scene may follow itself.
    return this.#take() ?? this.#bag.pop() ?? null;
  }

  #take(): SceneId | null {
    let index = this.#bag.findLastIndex((id) => id !== this.#onScreen && id !== this.#drawn);
    if (index < 0) index = this.#bag.findLastIndex((id) => id !== (this.#onScreen ?? this.#drawn));
    return this.#bag.splice(index, index < 0 ? 0 : 1)[0] ?? null;
  }
}

export interface Played {
  id: SceneId;
  seed: number;
}

const HISTORY_LENGTH = 24;

/** Scenes that left the screen, oldest first. */
export class History {
  #entries: Played[] = [];

  push(entry: Played): void {
    this.#entries.push(entry);
    if (this.#entries.length > HISTORY_LENGTH) this.#entries.shift();
  }

  /** The scene `steps` back; 1 is the one before the current scene. */
  back(steps: number): Played | undefined {
    return this.#entries.at(-steps);
  }

  /** Forgets the latest `steps` scenes. */
  drop(steps: number): void {
    this.#entries.length -= steps;
  }
}
