import type { SceneModule } from '../types';
import { antibody } from './antibody';
import { atomic } from './atomic';
import { atomsToLife } from './atoms-to-life';
import { cell } from './cell';
import { chemistry } from './chemistry';
import { crystal } from './crystal';
import { dna } from './dna';
import { drug } from './drug';
import { neural } from './neural';
import { protein } from './protein';
import { reactions } from './reactions';
import { stemCells } from './stem-cells';

/** All scenes, in the order the settings list them. */
export const SCENES: readonly SceneModule[] = [
  protein,
  chemistry,
  reactions,
  dna,
  stemCells,
  antibody,
  cell,
  drug,
  neural,
  atomic,
  crystal,
  atomsToLife,
];
