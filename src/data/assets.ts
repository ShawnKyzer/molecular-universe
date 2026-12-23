import { type Baked, readMub } from './format';

/** Loads baked data by name (`1ubq` reads `data/1ubq.mub`) and keeps it for the session. */
export class AssetStore {
  #cache = new Map<string, Promise<Baked>>();

  load(name: string): Promise<Baked> {
    let entry = this.#cache.get(name);
    if (!entry) {
      entry = fetchBaked(name);
      this.#cache.set(name, entry);
      entry.catch(() => this.#cache.delete(name));
    }
    return entry;
  }
}

async function fetchBaked(name: string): Promise<Baked> {
  const response = await fetch(new URL(`${import.meta.env.BASE_URL}data/${name}.mub`, document.baseURI));
  if (!response.ok) throw new Error(`Could not load ${name}.mub: ${response.status}`);
  return readMub(await response.arrayBuffer());
}
