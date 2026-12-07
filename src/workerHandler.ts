import type {
  StlToSvgOptions,
  StlToSvgResult,
  StlWorkerLoadSummary,
} from './types.js';
import { parseStlToPositions } from './stlParser.js';
import {
  projectTriangleSoupToSvg,
  suggestBestSlicePercent,
} from './stlSoupEngine.js';

export type StlWorkerRequest =
  | {
      id: number;
      type: 'load-stl';
      buffer: ArrayBuffer;
    }
  | {
      id: number;
      type: 'project';
      options?: StlToSvgOptions;
    }
  | {
      id: number;
      type: 'project-buffer';
      buffer: ArrayBuffer;
      options?: StlToSvgOptions;
    };

export type StlWorkerResponse =
  | {
      id: number;
      type: 'loaded';
      summary: StlWorkerLoadSummary;
    }
  | {
      id: number;
      type: 'projected';
      result: StlToSvgResult;
    }
  | {
      id: number;
      type: 'error';
      message: string;
    };

/**
 * Creates a pure, side-effect-free stateful STL projection worker message handler
 * (shared by the dedicated browser Web Worker entrypoint and deterministic Node.js tests).
 */
export function createStlProjectionWorkerHandler(): (
  req: StlWorkerRequest
) => StlWorkerResponse {
  let cachedPositions: Float32Array | null = null;
  let cachedFormat: 'binary' | 'ascii' | undefined;

  return (req: StlWorkerRequest): StlWorkerResponse => {
    try {
      if (req.type === 'load-stl') {
        const parsed = parseStlToPositions(req.buffer, { centerAndGround: true });
        cachedPositions = parsed.positions;
        cachedFormat = parsed.inputFormat;

        const suggestedSlicePercent =
          parsed.triangleCount <= 60_000
            ? suggestBestSlicePercent(parsed.positions, 0, parsed.sizeZMm)
            : 50;

        return {
          id: req.id,
          type: 'loaded',
          summary: {
            triangleCount: parsed.triangleCount,
            inputFormat: parsed.inputFormat,
            sizeXMm: parsed.sizeXMm,
            sizeYMm: parsed.sizeYMm,
            sizeZMm: parsed.sizeZMm,
            zMin: 0,
            zMax: parsed.sizeZMm,
            suggestedSlicePercent,
          },
        };
      }

      if (req.type === 'project') {
        if (!cachedPositions) {
          throw new Error('No STL loaded in projection worker.');
        }
        const result = projectTriangleSoupToSvg(cachedPositions, req.options ?? {});
        return {
          id: req.id,
          type: 'projected',
          result: {
            ...result,
            inputFormat: cachedFormat,
          },
        };
      }

      if (req.type === 'project-buffer') {
        const parsed = parseStlToPositions(req.buffer, {
          centerAndGround: req.options?.centerAndGround ?? true,
        });
        cachedPositions = parsed.positions;
        cachedFormat = parsed.inputFormat;
        const result = projectTriangleSoupToSvg(parsed.positions, req.options ?? {});
        return {
          id: req.id,
          type: 'projected',
          result: {
            ...result,
            inputFormat: parsed.inputFormat,
          },
        };
      }

      throw new Error('Unknown STL projection worker request.');
    } catch (err) {
      return {
        id: req.id,
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      };
    }
  };
}
