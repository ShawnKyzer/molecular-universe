interface Disposable {
  dispose(): void;
}

/** Owns GPU resources of one scene and releases them together, newest first. */
export class Track {
  #items: Disposable[] = [];

  add<T extends Disposable>(item: T): T {
    this.#items.push(item);
    return item;
  }

  disposeAll(): void {
    for (let item = this.#items.pop(); item !== undefined; item = this.#items.pop()) item.dispose();
  }
}
