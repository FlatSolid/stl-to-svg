import type {
  CanonicalProjectionAxis,
  ProjectionAxis,
  Vec2,
} from './types.js';

export const CANONICAL_AXES: readonly CanonicalProjectionAxis[] = [
  '+z',
  '-z',
  '+x',
  '-x',
  '+y',
  '-y',
] as const;

/**
 * Resolves either a canonical signed axis (`'+z'`, `'-z'`, `'+x'`, `'-x'`, `'+y'`, `'-y'`)
 * or a friendly CAD view alias (`'top'`, `'bottom'`, `'front'`, `'back'`, `'side'`, `'right'`, `'left'`)
 * into a canonical orthographic axis.
 */
export function normalizeProjectionAxis(axis: ProjectionAxis = '+z'): CanonicalProjectionAxis {
  switch (axis) {
    case '+z':
    case 'top':
      return '+z';
    case '-z':
    case 'bottom':
      return '-z';
    case '-y':
    case 'front':
      return '-y';
    case '+y':
    case 'back':
      return '+y';
    case '+x':
    case 'side':
    case 'right':
      return '+x';
    case '-x':
    case 'left':
      return '-x';
    default: {
      const exhaustive: never = axis;
      throw new Error(`Unsupported projection axis: ${String(exhaustive)}`);
    }
  }
}

/**
 * Returns the unit orthographic camera view direction (pointing from model toward camera).
 */
export function getAxisViewDir(axis: CanonicalProjectionAxis): [number, number, number] {
  switch (axis) {
    case '+z':
      return [0, 0, 1];
    case '-z':
      return [0, 0, -1];
    case '+x':
      return [1, 0, 0];
    case '-x':
      return [-1, 0, 0];
    case '+y':
      return [0, 1, 0];
    case '-y':
      return [0, -1, 0];
  }
}

/**
 * Projects a 3D point into right-handed orthographic 2D CAD coordinates `[u, v]`
 * (where `u` points right, `v` points up, and `u × v === viewDir`).
 */
export function projectPoint2D(
  x: number,
  y: number,
  z: number,
  axis: CanonicalProjectionAxis
): Vec2 {
  switch (axis) {
    case '+z':
      return [x, y];
    case '-z':
      return [x, -y];
    case '-y':
      return [x, z];
    case '+y':
      return [-x, z];
    case '+x':
      return [y, z];
    case '-x':
      return [-y, z];
  }
}

/**
 * Projects a 3D point into `[u, v, depth]` where larger `depth` is closer to the orthographic camera
 * and `u × v === viewDir`.
 */
export function projectPointWithDepth(
  x: number,
  y: number,
  z: number,
  axis: CanonicalProjectionAxis
): [number, number, number] {
  switch (axis) {
    case '+z':
      return [x, y, z];
    case '-z':
      return [x, -y, -z];
    case '-y':
      return [x, z, -y];
    case '+y':
      return [-x, z, y];
    case '+x':
      return [y, z, x];
    case '-x':
      return [-y, z, -x];
  }
}
