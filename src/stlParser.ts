import type {
  ParsedStlMesh,
  ParseStlOptions,
  StlBinaryInput,
  StlBoundingBox,
  StlFileFormat,
} from './types.js';

const DEGENERATE_AREA2_EPS = 1e-18;
const ASCII_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MB streaming chunks for large ASCII STLs

/**
 * Normalizes an `ArrayBuffer`, `TypedArray`, `DataView`, or Node.js `Buffer`
 * (including pooled buffers with non-zero `byteOffset`) into a tight, zero-offset `ArrayBuffer`.
 */
export function normalizeStlInput(input: StlBinaryInput): ArrayBuffer {
  if (input instanceof ArrayBuffer) {
    return input;
  }
  if (ArrayBuffer.isView(input)) {
    if (
      input.byteOffset === 0 &&
      input.byteLength === input.buffer.byteLength &&
      input.buffer instanceof ArrayBuffer
    ) {
      return input.buffer;
    }
    const copy = new Uint8Array(input.byteLength);
    copy.set(new Uint8Array(input.buffer, input.byteOffset, input.byteLength));
    return copy.buffer;
  }
  throw new TypeError('Expected an ArrayBuffer, TypedArray, DataView, or Node.js Buffer.');
}

/**
 * Accurate Binary vs. ASCII STL format detector.
 * Never fooled by Binary STLs whose 80-byte header begins with `"solid"`.
 */
export function detectStlFormat(input: StlBinaryInput): StlFileFormat {
  const buffer = normalizeStlInput(input);
  const byteLength = buffer.byteLength;
  if (byteLength < 15) {
    throw new Error('STL file is too small to contain valid 3D geometry.');
  }

  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  if (byteLength >= 84) {
    const faceCount = view.getUint32(80, true);
    const expectedSize = 84 + faceCount * 50;
    if (faceCount > 0 && expectedSize === byteLength) {
      return 'binary';
    }
    if (faceCount === 0 && byteLength === 84) {
      return 'binary';
    }
  }

  const probeLen = Math.min(4096, byteLength);
  let hasNullByte = false;
  for (let i = 0; i < probeLen; i++) {
    if (bytes[i] === 0) {
      hasNullByte = true;
      break;
    }
  }

  if (!hasNullByte) {
    const headText = new TextDecoder('utf-8', { fatal: false }).decode(
      bytes.subarray(0, probeLen)
    );
    if (/\bfacet\b/i.test(headText) && /\bvertex\b/i.test(headText)) {
      return 'ascii';
    }
    if (byteLength > probeLen) {
      const wider = new TextDecoder('utf-8', { fatal: false }).decode(
        bytes.subarray(0, Math.min(65536, byteLength))
      );
      if (/\bfacet\b/i.test(wider) && /\bvertex\b/i.test(wider)) {
        return 'ascii';
      }
    }
  }

  if (byteLength >= 84) {
    const faceCount = view.getUint32(80, true);
    const expectedSize = 84 + faceCount * 50;
    if (faceCount > 0 && expectedSize <= byteLength && byteLength - expectedSize <= 1024) {
      return 'binary';
    }
  }

  throw new Error('Unrecognized or corrupted STL file. Expected valid Binary or ASCII STL.');
}

function isValidTriangle(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number
): boolean {
  if (
    !Number.isFinite(ax) ||
    !Number.isFinite(ay) ||
    !Number.isFinite(az) ||
    !Number.isFinite(bx) ||
    !Number.isFinite(by) ||
    !Number.isFinite(bz) ||
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !Number.isFinite(cz)
  ) {
    return false;
  }
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const acx = cx - ax;
  const acy = cy - ay;
  const acz = cz - az;
  const nx = aby * acz - abz * acy;
  const ny = abz * acx - abx * acz;
  const nz = abx * acy - aby * acx;
  const area2Sq = nx * nx + ny * ny + nz * nz;
  return area2Sq > DEGENERATE_AREA2_EPS;
}

/**
 * Pure zero-Three.js Binary & streaming-chunked ASCII STL parser.
 * Accepts `ArrayBuffer`, `Uint8Array`, `DataView`, or Node.js `Buffer` (including pooled views
 * with non-zero `byteOffset`), strips degenerate triangles, and returns a `Float32Array` triangle soup.
 */
export function parseStlToPositions(
  input: StlBinaryInput,
  options: ParseStlOptions = {}
): ParsedStlMesh {
  const buffer = normalizeStlInput(input);
  const inputBytes = buffer.byteLength;
  const inputFormat = detectStlFormat(buffer);
  const centerAndGround = options.centerAndGround ?? true;

  let rawTriangleCount = 0;
  let cleanTriangleCount = 0;
  let degenerateRemoved = 0;
  let positions: Float32Array;

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  const updateBbox = (x: number, y: number, z: number) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  };

  if (inputFormat === 'binary') {
    const view = new DataView(buffer);
    rawTriangleCount = view.getUint32(80, true);
    if (rawTriangleCount === 0) {
      throw new Error('STL file contains 0 triangles.');
    }
    const maxReadable = Math.floor((inputBytes - 84) / 50);
    rawTriangleCount = Math.min(rawTriangleCount, maxReadable);

    const out = new Float32Array(rawTriangleCount * 9);
    let writePtr = 0;
    let offset = 84;

    for (let t = 0; t < rawTriangleCount; t++) {
      offset += 12; // skip stored normal
      const ax = view.getFloat32(offset, true);
      const ay = view.getFloat32(offset + 4, true);
      const az = view.getFloat32(offset + 8, true);
      const bx = view.getFloat32(offset + 12, true);
      const by = view.getFloat32(offset + 16, true);
      const bz = view.getFloat32(offset + 20, true);
      const cx = view.getFloat32(offset + 24, true);
      const cy = view.getFloat32(offset + 28, true);
      const cz = view.getFloat32(offset + 32, true);
      offset += 38; // 36 bytes vertices + 2 bytes attribute byte count

      if (!isValidTriangle(ax, ay, az, bx, by, bz, cx, cy, cz)) {
        degenerateRemoved++;
        continue;
      }

      out[writePtr] = ax;
      out[writePtr + 1] = ay;
      out[writePtr + 2] = az;
      out[writePtr + 3] = bx;
      out[writePtr + 4] = by;
      out[writePtr + 5] = bz;
      out[writePtr + 6] = cx;
      out[writePtr + 7] = cy;
      out[writePtr + 8] = cz;
      writePtr += 9;
      cleanTriangleCount++;

      updateBbox(ax, ay, az);
      updateBbox(bx, by, bz);
      updateBbox(cx, cy, cz);
    }

    positions = writePtr === out.length ? out : out.subarray(0, writePtr).slice();
  } else {
    const bytes = new Uint8Array(buffer);
    const decoder = new TextDecoder('utf-8', { fatal: false });
    const estTris = Math.max(256, Math.ceil(inputBytes / 210));
    let out = new Float32Array(estTris * 9);
    let writePtr = 0;

    const vertBuf = new Float64Array(9);
    let vertInTri = 0;

    const ensureCapacity = (neededFloats: number) => {
      if (neededFloats <= out.length) return;
      let nextLen = out.length * 2;
      while (nextLen < neededFloats) nextLen *= 2;
      const grown = new Float32Array(nextLen);
      grown.set(out);
      out = grown;
    };

    const vertexRe =
      /vertex\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/gi;

    let pos = 0;

    while (pos < inputBytes) {
      let end = Math.min(pos + ASCII_CHUNK_BYTES, inputBytes);
      if (end < inputBytes) {
        while (end < inputBytes && bytes[end] !== 10) {
          end++;
        }
        if (end < inputBytes) end++;
      }

      const chunkStr = decoder.decode(bytes.subarray(pos, end));
      pos = end;

      vertexRe.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = vertexRe.exec(chunkStr)) !== null) {
        const vx = Number(m[1]);
        const vy = Number(m[2]);
        const vz = Number(m[3]);
        const base = vertInTri * 3;
        vertBuf[base] = vx;
        vertBuf[base + 1] = vy;
        vertBuf[base + 2] = vz;
        vertInTri++;

        if (vertInTri === 3) {
          vertInTri = 0;
          rawTriangleCount++;
          const ax = vertBuf[0];
          const ay = vertBuf[1];
          const az = vertBuf[2];
          const bx = vertBuf[3];
          const by = vertBuf[4];
          const bz = vertBuf[5];
          const cx = vertBuf[6];
          const cy = vertBuf[7];
          const cz = vertBuf[8];

          if (!isValidTriangle(ax, ay, az, bx, by, bz, cx, cy, cz)) {
            degenerateRemoved++;
            continue;
          }

          ensureCapacity(writePtr + 9);
          out[writePtr] = ax;
          out[writePtr + 1] = ay;
          out[writePtr + 2] = az;
          out[writePtr + 3] = bx;
          out[writePtr + 4] = by;
          out[writePtr + 5] = bz;
          out[writePtr + 6] = cx;
          out[writePtr + 7] = cy;
          out[writePtr + 8] = cz;
          writePtr += 9;
          cleanTriangleCount++;

          updateBbox(ax, ay, az);
          updateBbox(bx, by, bz);
          updateBbox(cx, cy, cz);
        }
      }
    }

    positions = out.subarray(0, writePtr).slice();
  }

  if (cleanTriangleCount < 1) {
    throw new Error('STL contains no valid non-degenerate triangles.');
  }

  const sizeXMm = Math.max(0, maxX - minX);
  const sizeYMm = Math.max(0, maxY - minY);
  const sizeZMm = Math.max(0, maxZ - minZ);

  const originalBounds: StlBoundingBox = {
    minX,
    minY,
    minZ,
    maxX,
    maxY,
    maxZ,
    sizeXMm,
    sizeYMm,
    sizeZMm,
  };

  let bounds: StlBoundingBox = originalBounds;

  if (centerAndGround) {
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    for (let i = 0; i < positions.length; i += 3) {
      positions[i] -= cx;
      positions[i + 1] -= cy;
      positions[i + 2] -= minZ;
    }
    bounds = {
      minX: -sizeXMm * 0.5,
      maxX: sizeXMm * 0.5,
      minY: -sizeYMm * 0.5,
      maxY: sizeYMm * 0.5,
      minZ: 0,
      maxZ: sizeZMm,
      sizeXMm,
      sizeYMm,
      sizeZMm,
    };
  }

  return {
    positions,
    triangleCount: cleanTriangleCount,
    rawTriangleCount,
    degenerateRemoved,
    inputFormat,
    inputBytes,
    bounds,
    originalBounds,
    sizeXMm,
    sizeYMm,
    sizeZMm,
  };
}

/**
 * Encodes a non-indexed triangle soup (`triCount * 9` floats) into compact 50-bytes/triangle Binary STL.
 */
export function encodeBinaryStlFromSoup(
  positions: Float32Array,
  headerText = 'FlatSolid Binary STL (mm)'
): ArrayBuffer {
  const triCount = Math.floor(positions.length / 9);
  const buffer = new ArrayBuffer(84 + triCount * 50);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  const hdr = headerText.slice(0, 79);
  for (let i = 0; i < hdr.length; i++) {
    bytes[i] = hdr.charCodeAt(i) & 0x7f;
  }
  view.setUint32(80, triCount, true);

  let offset = 84;
  for (let t = 0; t < triCount; t++) {
    const b = t * 9;
    const ax = positions[b];
    const ay = positions[b + 1];
    const az = positions[b + 2];
    const bx = positions[b + 3];
    const by = positions[b + 4];
    const bz = positions[b + 5];
    const cx = positions[b + 6];
    const cy = positions[b + 7];
    const cz = positions[b + 8];

    const abx = bx - ax;
    const aby = by - ay;
    const abz = bz - az;
    const acx = cx - ax;
    const acy = cy - ay;
    const acz = cz - az;
    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-12) {
      nx /= len;
      ny /= len;
      nz /= len;
    } else {
      nx = 0;
      ny = 0;
      nz = 1;
    }

    view.setFloat32(offset, nx, true);
    view.setFloat32(offset + 4, ny, true);
    view.setFloat32(offset + 8, nz, true);
    view.setFloat32(offset + 12, ax, true);
    view.setFloat32(offset + 16, ay, true);
    view.setFloat32(offset + 20, az, true);
    view.setFloat32(offset + 24, bx, true);
    view.setFloat32(offset + 28, by, true);
    view.setFloat32(offset + 32, bz, true);
    view.setFloat32(offset + 36, cx, true);
    view.setFloat32(offset + 40, cy, true);
    view.setFloat32(offset + 44, cz, true);
    view.setUint16(offset + 48, 0, true);
    offset += 50;
  }

  return buffer;
}

/**
 * Encodes a non-indexed triangle soup (`triCount * 9` floats) into standard ASCII STL text (`ArrayBuffer`).
 */
export function encodeAsciiStlFromSoup(
  positions: Float32Array,
  solidName = 'cad_part'
): ArrayBuffer {
  const triCount = Math.floor(positions.length / 9);
  const chunks: string[] = [`solid ${solidName}\n`];

  const batchSize = 2000;
  for (let start = 0; start < triCount; start += batchSize) {
    const end = Math.min(start + batchSize, triCount);
    const lines: string[] = [];
    for (let t = start; t < end; t++) {
      const b = t * 9;
      const ax = positions[b];
      const ay = positions[b + 1];
      const az = positions[b + 2];
      const bx = positions[b + 3];
      const by = positions[b + 4];
      const bz = positions[b + 5];
      const cx = positions[b + 6];
      const cy = positions[b + 7];
      const cz = positions[b + 8];

      const abx = bx - ax;
      const aby = by - ay;
      const abz = bz - az;
      const acx = cx - ax;
      const acy = cy - ay;
      const acz = cz - az;
      let nx = aby * acz - abz * acy;
      let ny = abz * acx - abx * acz;
      let nz = abx * acy - aby * acx;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;

      lines.push(
        `  facet normal ${nx.toExponential(6)} ${ny.toExponential(6)} ${nz.toExponential(6)}\n` +
          `    outer loop\n` +
          `      vertex ${ax.toExponential(6)} ${ay.toExponential(6)} ${az.toExponential(6)}\n` +
          `      vertex ${bx.toExponential(6)} ${by.toExponential(6)} ${bz.toExponential(6)}\n` +
          `      vertex ${cx.toExponential(6)} ${cy.toExponential(6)} ${cz.toExponential(6)}\n` +
          `    endloop\n` +
          `  endfacet\n`
      );
    }
    chunks.push(lines.join(''));
  }

  chunks.push(`endsolid ${solidName}\n`);
  const encoded = new TextEncoder().encode(chunks.join(''));
  return encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
}
