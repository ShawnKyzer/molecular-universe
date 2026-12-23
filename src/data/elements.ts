export interface ElementInfo {
  symbol: string;
  /** Covalent radius in ångström (Cordero 2008). */
  covalent: number;
  /** Van der Waals radius in ångström. */
  vdw: number;
  /** IUPAC standard atomic weight in g/mol. */
  mass: number;
  /** CPK colour, tuned to the palette. */
  color: string;
}

/** Elements the show uses, by atomic number. */
export const ELEMENTS: Readonly<Record<number, ElementInfo>> = {
  1: { symbol: 'H', covalent: 0.31, vdw: 1.1, mass: 1.008, color: '#E8F4FF' },
  6: { symbol: 'C', covalent: 0.76, vdw: 1.7, mass: 12.011, color: '#4A586C' },
  7: { symbol: 'N', covalent: 0.71, vdw: 1.55, mass: 14.007, color: '#3478FF' },
  8: { symbol: 'O', covalent: 0.66, vdw: 1.52, mass: 15.999, color: '#FF5A4F' },
  11: { symbol: 'Na', covalent: 1.66, vdw: 2.27, mass: 22.98976928, color: '#9855FF' },
  15: { symbol: 'P', covalent: 1.07, vdw: 1.8, mass: 30.973761998, color: '#FF9F43' },
  16: { symbol: 'S', covalent: 1.05, vdw: 1.8, mass: 32.06, color: '#FFC857' },
  17: { symbol: 'Cl', covalent: 1.02, vdw: 1.75, mass: 35.45, color: '#00F5A0' },
  26: { symbol: 'Fe', covalent: 1.32, vdw: 2, mass: 55.845, color: '#FF9F43' },
  34: { symbol: 'Se', covalent: 1.2, vdw: 1.9, mass: 78.971, color: '#FFC857' },
};

export function element(z: number): ElementInfo {
  const info = ELEMENTS[z];
  if (!info) throw new RangeError(`No data for element ${z}`);
  return info;
}

const BY_SYMBOL = new Map(Object.entries(ELEMENTS).map(([z, e]) => [e.symbol.toUpperCase(), Number(z)]));

/** Case-insensitive, because PDB files write `FE` and SDF files `Fe`. */
export function atomicNumber(symbol: string): number {
  const z = BY_SYMBOL.get(symbol.toUpperCase());
  if (z === undefined) throw new RangeError(`Unknown element ${symbol}`);
  return z;
}
