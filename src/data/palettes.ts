import { Color } from 'three';
import type { Palette, PaletteName } from '../types';

const signature: Palette = {
  background: new Color('#030812'),
  bond: new Color('#00E5FF'),
  protein: new Color('#3478FF'),
  cell: new Color('#00F5A0'),
  genetic: new Color('#9855FF'),
  reaction: new Color('#FFC857'),
  text: new Color('#E8F4FF'),
};

export const PALETTES: Readonly<Record<PaletteName, Palette>> = {
  signature,
  arctic: {
    ...signature,
    protein: new Color('#5AA9FF'),
    cell: new Color('#8CF5E4'),
    genetic: new Color('#A9B8FF'),
    reaction: new Color('#E8F4FF'),
  },
  ember: {
    ...signature,
    protein: new Color('#FF8A5B'),
    cell: new Color('#FFC857'),
    genetic: new Color('#C76BFF'),
    reaction: new Color('#FFE2A8'),
  },
};
