import type { SceneModule } from '../types';
import { cell } from './cell';
import { chemistry } from './chemistry';
import { drug } from './drug';
import { atomic } from './atomic';
import { dna } from './dna';
import { neural } from './neural';
import { protein } from './protein';
import { stemCells } from './stem-cells';

/** All scenes, in the order the settings list them. */
export const SCENES: readonly SceneModule[] = [protein, chemistry, dna, stemCells, cell, drug, neural, atomic];
