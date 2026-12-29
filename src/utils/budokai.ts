import JSZip from 'jszip';
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';

export type BudokaiRootFormat = 'AMB' | 'AMO' | 'AMG' | 'AMT' | 'UNKNOWN';

export type BudokaiAssetRole = 'character' | 'stage' | 'object';

export interface DecodedAmtTexture {
  index: number;
  id: number;
  width: number;
  height: number;
  psm: number;
  psmLabel: string;
  flags: number;
  rgba: Uint8ClampedArray;
  dataUrl: string;
  isToonRamp: boolean;
  hasColor: boolean;
  hasAlphaCutout: boolean;
  avgLuma: number;
}

export interface BudokaiSubmesh {
  id: string;
  name: string;
  amgIndex: number;
  nodeIndex: number;
  submeshIndex: number;
  diffuseTexIndex: number | null;
  toonTexIndex: number | null;
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  vertexCount: number;
  triangleCount: number;
}

export interface BudokaiAmgSlot {
  index: number;
  offset: number;
  size: number;
  nodeCount: number;
  nodeNames: string[];
  submeshes: BudokaiSubmesh[];
  totalVertices: number;
  totalTriangles: number;
}

export interface BudokaiAssetChunk {
  index: number;
  tag: string;
  offset: number;
  size: number;
  id: number;
}

export interface BudokaiDecodeOptions {
  flipV?: boolean;
  nibbleSwap4bpp?: boolean;
  csm1Unswizzle8bpp?: boolean;
  forceOpaqueZeroAlpha?: boolean;
  includeToonRamps?: boolean;
  selectedAmgIndices?: number[];
}

export interface ParsedBudokaiAsset {
  sourceName: string;
  rootFormat: BudokaiRootFormat;
  fileSize: number;
  chunks: BudokaiAssetChunk[];
  amgSlots: BudokaiAmgSlot[];
  textures: DecodedAmtTexture[];
  warnings: string[];
  hasModel: boolean;
  hasTextures: boolean;
  totalVertices: number;
  totalTriangles: number;
}

function readAscii(bytes: Uint8Array, start: number, len: number): string {
  let out = '';
  const end = Math.min(bytes.length, start + len);
  for (let i = start; i < end; i += 1) {
    const c = bytes[i];
    if (c === 0) break;
    out += c >= 32 && c <= 126 ? String.fromCharCode(c) : '';
  }
  return out.trim();
}

function hasMagic(bytes: Uint8Array, offset: number, magic: string): boolean {
  if (offset < 0 || offset + magic.length > bytes.length) return false;
  for (let i = 0; i < magic.length; i += 1) {
    if (bytes[offset + i] !== magic.charCodeAt(i)) return false;
  }
  return true;
}

function isGifUploadHeader(bytes: Uint8Array, offset: number): boolean {
  if (offset + 32 > bytes.length) return false;
  return (
    bytes[offset + 12] === 0x01 &&
    bytes[offset + 14] === 0x00 &&
    bytes[offset + 15] === 0x50 &&
    bytes[offset + 23] === 0x08
  );
}

function psmToLabel(psm: number): string {
  switch (psm) {
    case 0x00:
      return 'PSMCT32 (32bpp)';
    case 0x01:
      return 'PSMCT24 (24bpp)';
    case 0x02:
      return 'PSMCT16 (16bpp)';
    case 0x0a:
      return 'PSMCT16S (16bpp)';
    case 0x13:
      return 'PSMT8 (8bpp / 256 cores)';
    case 0x14:
      return 'PSMT4 (4bpp / 16 cores)';
    default:
      return `PSM 0x${psm.toString(16).toUpperCase()}`;
  }
}

function ps2AlphaToByte(a: number, forceOpaqueZero: boolean, maxAlpha: number): number {
  if (forceOpaqueZero && maxAlpha === 0) return 255;
  if (maxAlpha > 0 && maxAlpha <= 0x80) {
    return Math.min(255, Math.round((a * 255) / 128));
  }
  return a;
}

/**
 * Unswizzles a PS2 CSM1 256-color CLUT index (swaps blocks of 8 colors inside every 32 entries).
 */
function csm1Index(i: number): number {
  return (i & 0xe7) | ((i & 0x10) >> 1) | ((i & 0x08) << 1);
}

function rgbaToDataUrl(rgba: Uint8ClampedArray, width: number, height: number): string {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, width);
  canvas.height = Math.max(1, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  const imageData = new ImageData(new Uint8ClampedArray(rgba), width, height);
  ctx.putImageData(imageData, 0, 0);
  return canvas.toDataURL('image/png');
}

function decodeAmtBlock(
  bytes: Uint8Array,
  baseOffset: number,
  blockSize: number,
  options: BudokaiDecodeOptions,
  warnings: string[],
): DecodedAmtTexture[] {
  const slice = bytes.subarray(baseOffset, Math.min(bytes.length, baseOffset + blockSize));
  if (slice.length < 0x20 || !hasMagic(slice, 0, '#AMT')) {
    return [];
  }
  const view = new DataView(slice.buffer, slice.byteOffset, slice.byteLength);
  const texCount = view.getUint32(0x10, true);
  const tableOffset = view.getUint32(0x14, true);

  if (texCount === 0 || texCount > 512 || tableOffset + texCount * 4 > slice.length) {
    warnings.push(`Tabela #AMT inválida (contagem: ${texCount}).`);
    return [];
  }

  const textures: DecodedAmtTexture[] = [];
  const nibbleSwap = options.nibbleSwap4bpp ?? false;
  const csm1 = options.csm1Unswizzle8bpp ?? false;
  const forceOpaque = options.forceOpaqueZeroAlpha ?? true;

  for (let i = 0; i < texCount; i += 1) {
    const descOff = view.getUint32(tableOffset + i * 4, true);
    if (descOff + 0x30 > slice.length) continue;

    const id = view.getUint32(descOff + 0x00, true);
    const flags = view.getUint32(descOff + 0x04, true);
    const psm = view.getUint32(descOff + 0x08, true);
    const width = view.getUint16(descOff + 0x10, true);
    const height = view.getUint16(descOff + 0x12, true);
    const rawPxOff = view.getUint32(descOff + 0x14, true);
    const pxSize = view.getUint32(descOff + 0x18, true);
    const rawClutOff = view.getUint32(descOff + 0x24, true);
    const clutSize = view.getUint32(descOff + 0x28, true);

    if (width === 0 || height === 0 || width > 2048 || height > 2048) {
      continue;
    }

    const pxOff = isGifUploadHeader(slice, rawPxOff) ? rawPxOff + 0x20 : rawPxOff;
    const clutOff = isGifUploadHeader(slice, rawClutOff) ? rawClutOff + 0x20 : rawClutOff;

    const rgba = new Uint8ClampedArray(width * height * 4);
    const totalPixels = width * height;
    let isToonRamp = false;

    if (psm === 0x14) {
      // PSMT4: 4bpp indexed, 16-color RGBA32 CLUT
      const pal = new Uint8Array(16 * 4);
      const palAvail = Math.min(pal.length, Math.max(0, slice.length - clutOff), clutSize || 64);
      if (clutOff < slice.length && palAvail > 0) {
        pal.set(slice.subarray(clutOff, clutOff + palAvail));
      }
      let maxA = 0;
      for (let p = 0; p < 16; p += 1) maxA = Math.max(maxA, pal[p * 4 + 3]);

      const pxEnd = Math.min(slice.length, pxOff + Math.max(pxSize, Math.ceil(totalPixels / 2)));
      const pxData = slice.subarray(pxOff, pxEnd);
      for (let idx = 0; idx < totalPixels; idx += 1) {
        const byte = pxData[idx >> 1] ?? 0;
        const isHigh = (idx & 1) === 1;
        const ci = nibbleSwap
          ? isHigh
            ? byte & 0x0f
            : (byte >> 4) & 0x0f
          : isHigh
            ? (byte >> 4) & 0x0f
            : byte & 0x0f;
        const dst = idx * 4;
        rgba[dst] = pal[ci * 4];
        rgba[dst + 1] = pal[ci * 4 + 1];
        rgba[dst + 2] = pal[ci * 4 + 2];
        rgba[dst + 3] = ps2AlphaToByte(pal[ci * 4 + 3], forceOpaque, maxA);
      }
    } else if (psm === 0x13) {
      // PSMT8: 8bpp indexed, 256-color RGBA32 CLUT
      const pal = new Uint8Array(256 * 4);
      const palAvail = Math.min(pal.length, Math.max(0, slice.length - clutOff), clutSize || 1024);
      if (clutOff < slice.length && palAvail > 0) {
        pal.set(slice.subarray(clutOff, clutOff + palAvail));
      }
      let maxA = 0;
      let nonZeroColors = 0;
      for (let p = 0; p < 256; p += 1) {
        maxA = Math.max(maxA, pal[p * 4 + 3]);
        if (pal[p * 4] || pal[p * 4 + 1] || pal[p * 4 + 2]) nonZeroColors += 1;
      }
      // Budokai 3 toon ramps are typically 64x64 8bpp with very few palette colors
      isToonRamp = width === 64 && height === 64 && nonZeroColors <= 16;

      const pxData = slice.subarray(pxOff, Math.min(slice.length, pxOff + totalPixels));
      for (let idx = 0; idx < totalPixels; idx += 1) {
        const rawCi = pxData[idx] ?? 0;
        const ci = csm1 ? csm1Index(rawCi) : rawCi;
        const dst = idx * 4;
        rgba[dst] = pal[ci * 4];
        rgba[dst + 1] = pal[ci * 4 + 1];
        rgba[dst + 2] = pal[ci * 4 + 2];
        rgba[dst + 3] = ps2AlphaToByte(pal[ci * 4 + 3], forceOpaque, maxA);
      }
    } else if (psm === 0x00) {
      // PSMCT32: direct RGBA
      const pxData = slice.subarray(pxOff, Math.min(slice.length, pxOff + totalPixels * 4));
      let maxA = 0;
      for (let idx = 0; idx < totalPixels; idx += 1) {
        maxA = Math.max(maxA, pxData[idx * 4 + 3] ?? 0);
      }
      for (let idx = 0; idx < totalPixels; idx += 1) {
        const s = idx * 4;
        rgba[s] = pxData[s] ?? 0;
        rgba[s + 1] = pxData[s + 1] ?? 0;
        rgba[s + 2] = pxData[s + 2] ?? 0;
        rgba[s + 3] = ps2AlphaToByte(pxData[s + 3] ?? 255, forceOpaque, maxA);
      }
    } else if (psm === 0x01) {
      // PSMCT24: direct RGB
      const pxData = slice.subarray(pxOff, Math.min(slice.length, pxOff + totalPixels * 3));
      for (let idx = 0; idx < totalPixels; idx += 1) {
        const s = idx * 3;
        const d = idx * 4;
        rgba[d] = pxData[s] ?? 0;
        rgba[d + 1] = pxData[s + 1] ?? 0;
        rgba[d + 2] = pxData[s + 2] ?? 0;
        rgba[d + 3] = 255;
      }
    } else if (psm === 0x02 || psm === 0x0a) {
      // PSMCT16: RGBA5551
      const pxEnd = Math.min(slice.length, pxOff + totalPixels * 2);
      const pView = new DataView(slice.buffer, slice.byteOffset + pxOff, Math.max(0, pxEnd - pxOff));
      for (let idx = 0; idx < totalPixels && idx * 2 + 2 <= pView.byteLength; idx += 1) {
        const val = pView.getUint16(idx * 2, true);
        const d = idx * 4;
        rgba[d] = ((val & 0x1f) * 255) / 31;
        rgba[d + 1] = (((val >> 5) & 0x1f) * 255) / 31;
        rgba[d + 2] = (((val >> 10) & 0x1f) * 255) / 31;
        rgba[d + 3] = val & 0x8000 ? 255 : 255;
      }
    } else {
      warnings.push(`Textura #${i} usa formato PSM desconhecido (0x${psm.toString(16)}).`);
      continue;
    }

    // Analyze real color saturation, luminance, and alpha cutout presence
    let chromaPixels = 0;
    let transparentPixels = 0;
    let opaquePixels = 0;
    let lumaSum = 0;
    const step = Math.max(1, Math.floor(totalPixels / 4096));
    let sampled = 0;
    for (let idx = 0; idx < totalPixels; idx += step) {
      const p = idx * 4;
      const r = rgba[p];
      const g = rgba[p + 1];
      const b = rgba[p + 2];
      const a = rgba[p + 3];
      const mx = Math.max(r, g, b);
      const mn = Math.min(r, g, b);
      if (mx - mn >= 20) chromaPixels += 1;
      if (a < 120) transparentPixels += 1;
      else opaquePixels += 1;
      lumaSum += 0.299 * r + 0.587 * g + 0.114 * b;
      sampled += 1;
    }
    const hasColor = sampled > 0 && chromaPixels / sampled >= 0.015;
    const hasAlphaCutout =
      sampled > 0 && transparentPixels > 0 && opaquePixels > 0 && transparentPixels / sampled >= 0.02;
    const avgLuma = sampled > 0 ? lumaSum / sampled : 0;

    const dataUrl = rgbaToDataUrl(rgba, width, height);
    textures.push({
      index: i,
      id,
      width,
      height,
      psm,
      psmLabel: psmToLabel(psm),
      flags,
      rgba,
      dataUrl,
      isToonRamp,
      hasColor,
      hasAlphaCutout,
      avgLuma,
    });
  }

  return textures;
}

function isSaneFloat(v: number, limit = 10000): boolean {
  return Number.isFinite(v) && Math.abs(v) < limit;
}

function isSamePos(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
): boolean {
  return (
    Math.abs(ax - bx) < 1e-6 &&
    Math.abs(ay - by) < 1e-6 &&
    Math.abs(az - bz) < 1e-6
  );
}

function parseSubmeshStrips(
  view: DataView,
  startOffset: number,
  endOffset: number,
  flipV: boolean,
): { positions: Float32Array; normals: Float32Array; uvs: Float32Array; triCount: number } | null {
  const posList: number[] = [];
  const normList: number[] = [];
  const uvList: number[] = [];

  let cursor = startOffset;
  let foundAny = false;

  const pushTri = (
    p0: [number, number, number],
    n0: [number, number, number],
    uv0: [number, number],
    p1: [number, number, number],
    n1: [number, number, number],
    uv1: [number, number],
    p2: [number, number, number],
    n2: [number, number, number],
    uv2: [number, number],
  ) => {
    if (
      isSamePos(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2]) ||
      isSamePos(p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]) ||
      isSamePos(p0[0], p0[1], p0[2], p2[0], p2[1], p2[2])
    ) {
      return;
    }
    posList.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]);
    normList.push(n0[0], n0[1], n0[2], n1[0], n1[1], n1[2], n2[0], n2[1], n2[2]);
    uvList.push(uv0[0], uv0[1], uv1[0], uv1[1], uv2[0], uv2[1]);
  };

  while (cursor + 16 <= endOffset) {
    const primType = view.getUint32(cursor, true);
    const vcnt = view.getUint32(cursor + 4, true);
    const w2 = view.getUint32(cursor + 8, true);
    const w3 = view.getUint32(cursor + 12, true);

    if (
      (primType === 0 || primType === 1) &&
      vcnt >= 3 &&
      vcnt <= 8192 &&
      w2 === 0 &&
      w3 === 0 &&
      cursor + 16 + vcnt * 48 <= endOffset + 16
    ) {
      // Quick sanity check on first vertex
      const v0 = cursor + 16;
      const fx = view.getFloat32(v0, true);
      const fy = view.getFloat32(v0 + 4, true);
      const fz = view.getFloat32(v0 + 8, true);
      const fw = view.getFloat32(v0 + 12, true);

      if (
        isSaneFloat(fx, 100000) &&
        isSaneFloat(fy, 100000) &&
        isSaneFloat(fz, 100000) &&
        (Math.abs(fw - 1) < 0.05 || Math.abs(fw) < 0.001)
      ) {
        foundAny = true;
        const verts: Array<{
          p: [number, number, number];
          n: [number, number, number];
          uv: [number, number];
        }> = [];
        for (let vi = 0; vi < vcnt; vi += 1) {
          const vo = v0 + vi * 48;
          if (vo + 40 > endOffset) break;
          const x = view.getFloat32(vo, true);
          const y = view.getFloat32(vo + 4, true);
          const z = view.getFloat32(vo + 8, true);
          let nx = view.getFloat32(vo + 16, true);
          let ny = view.getFloat32(vo + 20, true);
          let nz = view.getFloat32(vo + 24, true);
          const u = view.getFloat32(vo + 32, true);
          const v = view.getFloat32(vo + 36, true);

          if (!isSaneFloat(x, 100000) || !isSaneFloat(y, 100000) || !isSaneFloat(z, 100000)) {
            break;
          }
          if (!isSaneFloat(nx, 4) || !isSaneFloat(ny, 4) || !isSaneFloat(nz, 4)) {
            nx = 0;
            ny = 1;
            nz = 0;
          }
          const cu = isSaneFloat(u, 64) ? u : 0;
          const cv = isSaneFloat(v, 64) ? (flipV ? 1 - v : v) : 0;
          verts.push({ p: [x, y, z], n: [nx, ny, nz], uv: [cu, cv] });
        }

        if (primType === 1) {
          // Triangle strip with alternating winding
          for (let i = 0; i + 2 < verts.length; i += 1) {
            if ((i & 1) === 0) {
              pushTri(
                verts[i].p,
                verts[i].n,
                verts[i].uv,
                verts[i + 1].p,
                verts[i + 1].n,
                verts[i + 1].uv,
                verts[i + 2].p,
                verts[i + 2].n,
                verts[i + 2].uv,
              );
            } else {
              pushTri(
                verts[i + 1].p,
                verts[i + 1].n,
                verts[i + 1].uv,
                verts[i].p,
                verts[i].n,
                verts[i].uv,
                verts[i + 2].p,
                verts[i + 2].n,
                verts[i + 2].uv,
              );
            }
          }
        } else {
          // Triangle list
          for (let i = 0; i + 2 < verts.length; i += 3) {
            pushTri(
              verts[i].p,
              verts[i].n,
              verts[i].uv,
              verts[i + 1].p,
              verts[i + 1].n,
              verts[i + 1].uv,
              verts[i + 2].p,
              verts[i + 2].n,
              verts[i + 2].uv,
            );
          }
        }

        cursor = v0 + vcnt * 48 + 16;
        continue;
      }
    }

    cursor += 16;
  }

  if (!foundAny || posList.length === 0) return null;
  return {
    positions: new Float32Array(posList),
    normals: new Float32Array(normList),
    uvs: new Float32Array(uvList),
    triCount: posList.length / 9,
  };
}

function isValidTexId(id: number, texCount: number): boolean {
  if (id === 0xffffffff) return true;
  if (id > 511) return false;
  return texCount === 0 || id < texCount;
}

function readTexPair(
  view: DataView,
  sp: number,
  endOffset: number,
  texCount: number,
): { diffuse: number | null; toon: number | null } {
  // Layout A (AMG[0] skinned submesh): +0x10 = flags1, +0x14 = flags2, +0x18 = diffuseTex, +0x1C = toonTex
  if (sp + 0x20 <= endOffset) {
    const f1 = view.getUint32(sp + 0x10, true);
    const f2 = view.getUint32(sp + 0x14, true);
    const diff = view.getUint32(sp + 0x18, true);
    const toon = view.getUint32(sp + 0x1c, true);
    const flagsLookValid =
      (f1 === 0x1b5 || f1 === 0x1b4 || f1 === 0x1bd || f1 === 0xffffff || (f1 > 0 && f1 <= 0xfff)) &&
      (f2 === 0x29bd || f2 === 0x1b4 || f2 === 0x1bd || f2 === 0xffff || (f2 > 0 && f2 <= 0xffff));
    if (flagsLookValid && diff < 512 && isValidTexId(toon, texCount)) {
      return {
        diffuse: texCount === 0 || diff < texCount ? diff : null,
        toon: toon !== 0xffffffff ? toon : null,
      };
    }
  }
  // Layout B (AMG[1..N] rigid submesh): +0x00 = flags1, +0x04 = flags2, +0x08 = diffuseTex, +0x0C = toonTex
  if (sp + 0x10 <= endOffset) {
    const f1 = view.getUint32(sp + 0x00, true);
    const f2 = view.getUint32(sp + 0x04, true);
    const diff = view.getUint32(sp + 0x08, true);
    const toon = view.getUint32(sp + 0x0c, true);
    const flagsLookValid =
      (f1 === 0x1b5 || f1 === 0x1b4 || f1 === 0x1bd || f1 === 0xffffff || (f1 > 0 && f1 <= 0xfff)) &&
      (f2 === 0x29bd || f2 === 0x1b4 || f2 === 0x1bd || f2 === 0xffff || (f2 > 0 && f2 <= 0xffff));
    if (flagsLookValid && diff < 512 && isValidTexId(toon, texCount)) {
      return {
        diffuse: texCount === 0 || diff < texCount ? diff : null,
        toon: toon !== 0xffffffff ? toon : null,
      };
    }
  }
  return { diffuse: null, toon: null };
}

function decodeAmgBlock(
  bytes: Uint8Array,
  amgOffset: number,
  amgIndex: number,
  maxEnd: number,
  texCount: number,
  options: BudokaiDecodeOptions,
): BudokaiAmgSlot | null {
  if (amgOffset + 0x20 > maxEnd || !hasMagic(bytes, amgOffset, '#AMG')) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const nodeCount = view.getUint32(amgOffset + 0x10, true);
  const nodeTableOff = view.getUint32(amgOffset + 0x14, true);
  const declaredSize = view.getUint32(amgOffset + 0x1c, true);
  const amgEnd = Math.min(maxEnd, declaredSize > 0 ? amgOffset + declaredSize : maxEnd);

  // Read optional node names table immediately after amgOffset + declaredSize (32 bytes each)
  const nodeNames: string[] = [];
  if (declaredSize > 0 && nodeCount > 0 && nodeCount <= 256) {
    const nameBase = amgOffset + declaredSize;
    for (let i = 0; i < nodeCount; i += 1) {
      const off = nameBase + i * 32;
      if (off + 32 > maxEnd) break;
      const rawName = readAscii(bytes, off, 32);
      nodeNames.push(rawName || `node_${i}`);
    }
  }

  const submeshes: BudokaiSubmesh[] = [];
  const flipV = options.flipV ?? false;

  if (nodeCount > 0 && nodeCount <= 512 && amgOffset + nodeTableOff + nodeCount * 0x50 <= amgEnd) {
    for (let ni = 0; ni < nodeCount; ni += 1) {
      const nodePos = amgOffset + nodeTableOff + ni * 0x50;
      const geoRel = view.getUint32(nodePos + 0x34, true);
      if (geoRel === 0) continue;
      const gp = amgOffset + geoRel;
      if (gp + 0x20 > amgEnd) continue;

      const subPtr = view.getUint32(gp + 0x04, true);
      if (subPtr === 0) continue; // n01..nN skin patch tables point back into n00

      const subBase = amgOffset + subPtr;
      if (subBase + 0x10 > amgEnd) continue;

      const subCount = view.getUint32(subBase, true);
      if (subCount === 0 || subCount > 1024) continue;

      const tableStart = subBase + 0x10;
      if (tableStart + subCount * 4 > amgEnd) continue;

      // Determine end of this node's submesh region
      let nodeGeoEnd = amgEnd;
      if (ni + 1 < nodeCount) {
        const nextGeoRel = view.getUint32(amgOffset + nodeTableOff + (ni + 1) * 0x50 + 0x34, true);
        if (nextGeoRel > geoRel && amgOffset + nextGeoRel <= amgEnd) {
          nodeGeoEnd = amgOffset + nextGeoRel;
        }
      }

      const ptrs: number[] = [];
      for (let si = 0; si < subCount; si += 1) {
        ptrs.push(view.getUint32(tableStart + si * 4, true));
      }

      const nodeLabel = nodeNames[ni] ?? (ni === 0 ? 'BODY' : `NODE_${ni}`);

      for (let si = 0; si < subCount; si += 1) {
        const rel = ptrs[si];
        // Pointers are relative to gp (subBase - 0x10)
        const sp = gp + rel;
        if (sp < amgOffset || sp + 0x40 > nodeGeoEnd) continue;

        let subEnd = nodeGeoEnd;
        if (si + 1 < subCount && ptrs[si + 1] > rel) {
          subEnd = Math.min(nodeGeoEnd, gp + ptrs[si + 1]);
        }

        // Find command block (0x6000xxxx) inside the first 0x100 bytes if present
        let stripScanStart = sp + 0x80;
        for (let scan = sp; scan + 4 <= Math.min(subEnd, sp + 0xe0); scan += 16) {
          const cmd = view.getUint32(scan, true);
          if ((cmd & 0xff000000) === 0x60000000) {
            stripScanStart = scan + 0x20;
            break;
          }
        }
        if (stripScanStart >= subEnd) stripScanStart = sp;

        const parsed = parseSubmeshStrips(view, stripScanStart, subEnd, flipV);
        if (!parsed || parsed.triCount === 0) continue;

        const { diffuse, toon } = readTexPair(view, sp, subEnd, texCount);
        submeshes.push({
          id: `amg${amgIndex}_n${ni}_s${si}`,
          name: `${nodeLabel}_s${String(si).padStart(2, '0')}`,
          amgIndex,
          nodeIndex: ni,
          submeshIndex: si,
          diffuseTexIndex: diffuse,
          toonTexIndex: toon,
          positions: parsed.positions,
          normals: parsed.normals,
          uvs: parsed.uvs,
          vertexCount: parsed.positions.length / 3,
          triangleCount: parsed.triCount,
        });
      }
    }
  }

  let totalVertices = 0;
  let totalTriangles = 0;
  for (const s of submeshes) {
    totalVertices += s.vertexCount;
    totalTriangles += s.triangleCount;
  }

  return {
    index: amgIndex,
    offset: amgOffset,
    size: amgEnd - amgOffset,
    nodeCount,
    nodeNames,
    submeshes,
    totalVertices,
    totalTriangles,
  };
}

function decodeAmoBlock(
  bytes: Uint8Array,
  amoOffset: number,
  amoSize: number,
  texCount: number,
  options: BudokaiDecodeOptions,
  warnings: string[],
): BudokaiAmgSlot[] {
  const amoEnd = Math.min(bytes.length, amoOffset + amoSize);
  if (amoOffset + 0x20 > amoEnd || !hasMagic(bytes, amoOffset, '#AMO')) {
    return [];
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const amgCount = view.getUint32(amoOffset + 0x18, true);
  const amgTableOff = view.getUint32(amoOffset + 0x1c, true);
  const slots: BudokaiAmgSlot[] = [];

  if (amgCount > 0 && amgCount <= 512 && amoOffset + amgTableOff + amgCount * 4 <= amoEnd) {
    for (let i = 0; i < amgCount; i += 1) {
      const relPtr = view.getUint32(amoOffset + amgTableOff + i * 4, true);
      const absPtr = amoOffset + relPtr;
      if (absPtr < amoOffset || absPtr + 0x20 > amoEnd) continue;
      const slot = decodeAmgBlock(bytes, absPtr, i, amoEnd, texCount, options);
      if (slot) slots.push(slot);
    }
  } else {
    warnings.push(`Tabela #AMG inválida dentro de #AMO (contagem: ${amgCount}).`);
  }

  return slots;
}

function extractAmbChunks(
  bytes: Uint8Array,
  baseOffset = 0,
  maxEnd = bytes.length,
): BudokaiAssetChunk[] {
  const chunks: BudokaiAssetChunk[] = [];
  const sliceLen = maxEnd - baseOffset;
  if (sliceLen < 0x20 || !hasMagic(bytes, baseOffset, '#AMB')) return chunks;

  const view = new DataView(bytes.buffer, bytes.byteOffset + baseOffset, sliceLen);
  const count = view.getUint32(0x10, true);
  const tableOffset = view.getUint32(0x14, true);

  if (count > 0 && count <= 512 && tableOffset + count * 16 <= sliceLen) {
    for (let i = 0; i < count; i += 1) {
      const row = tableOffset + i * 16;
      const relOff = view.getUint32(row, true);
      const size = view.getUint32(row + 4, true);
      const id = view.getUint32(row + 8, true);
      if (relOff >= 16 && size >= 16 && relOff + size <= sliceLen) {
        const absOff = baseOffset + relOff;
        const tag = readAscii(bytes, absOff, 4) || 'BIN';
        chunks.push({ index: i, tag, offset: absOff, size, id });
      }
    }
  }

  // Fallback scan if header table didn't yield usable chunks
  if (chunks.length === 0) {
    const found: Array<{ offset: number; tag: string }> = [];
    for (let p = baseOffset + 0x20; p + 16 <= maxEnd; p += 16) {
      if (bytes[p] === 0x23) {
        const tag = readAscii(bytes, p, 4);
        if (
          tag === '#AMB' ||
          tag === '#AMO' ||
          tag === '#AMT' ||
          tag === '#AME' ||
          tag === '#AMG' ||
          tag === '#AMA' ||
          tag === '#AMN' ||
          tag === '#AMS'
        ) {
          found.push({ offset: p, tag });
        }
      }
    }
    for (let i = 0; i < found.length; i += 1) {
      const next = i + 1 < found.length ? found[i + 1].offset : maxEnd;
      chunks.push({
        index: i,
        tag: found[i].tag,
        offset: found[i].offset,
        size: next - found[i].offset,
        id: i,
      });
    }
  }

  return chunks;
}

function summarizeChunkTags(chunks: BudokaiAssetChunk[]): string {
  const counts = new Map<string, number>();
  for (const ch of chunks) {
    const key = ch.tag && ch.tag.startsWith('#') ? ch.tag : 'BIN';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  if (counts.size === 0) return 'nenhum sub-bloco identificado';
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([tag, n]) => `${tag}×${n}`)
    .join(', ');
}

/**
 * Lightweight probe for #AMB/.amo/.amg entries: checks recursively whether the container
 * actually contains #AMO/#AMG geometry or only textures/effects/animations.
 */
export function probeBudokaiContainerTags(bytes: Uint8Array): {
  rootTag: string;
  hasAmoOrAmg: boolean;
  hasAmt: boolean;
  hasEffectsOrAnim: boolean;
  tags: string[];
} {
  const rootTag = bytes.length >= 4 && bytes[0] === 0x23 ? readAscii(bytes, 0, 4) : '';
  const tagSet = new Set<string>();

  const visit = (base: number, end: number, depth: number) => {
    if (depth > 3 || end - base < 0x20) return;
    if (hasMagic(bytes, base, '#AMB')) {
      tagSet.add('#AMB');
      const inner = extractAmbChunks(bytes, base, end);
      for (const ch of inner) {
        if (ch.tag.startsWith('#')) tagSet.add(ch.tag);
        if (ch.tag === '#AMB' && ch.offset > base) {
          visit(ch.offset, ch.offset + ch.size, depth + 1);
        }
      }
      return;
    }
    if (hasMagic(bytes, base, '#AMO')) tagSet.add('#AMO');
    else if (hasMagic(bytes, base, '#AMG')) tagSet.add('#AMG');
    else if (hasMagic(bytes, base, '#AMT')) tagSet.add('#AMT');
    else if (rootTag.startsWith('#')) tagSet.add(rootTag);
  };

  visit(0, bytes.length, 0);

  // Quick 16-byte aligned check if top-level #AMB didn't expose nested #AMO/#AMG
  if (!tagSet.has('#AMO') && !tagSet.has('#AMG') && bytes.length >= 0x40) {
    const limit = Math.min(bytes.length, 512 * 1024);
    for (let p = 0x20; p + 16 <= limit; p += 16) {
      if (bytes[p] === 0x23 && bytes[p + 1] === 0x41 && bytes[p + 2] === 0x4d) {
        const tag = readAscii(bytes, p, 4);
        if (tag === '#AMO' || tag === '#AMG' || tag === '#AMT' || tag === '#AME' || tag === '#AMA' || tag === '#AMN' || tag === '#AMS') {
          tagSet.add(tag);
        }
      }
    }
  }

  return {
    rootTag: rootTag || 'BIN',
    hasAmoOrAmg: tagSet.has('#AMO') || tagSet.has('#AMG'),
    hasAmt: tagSet.has('#AMT'),
    hasEffectsOrAnim:
      tagSet.has('#AME') || tagSet.has('#AMA') || tagSet.has('#AMN') || tagSet.has('#AMS'),
    tags: Array.from(tagSet).sort(),
  };
}

export function parseBudokaiAsset(
  bytes: Uint8Array,
  sourceName: string,
  options: BudokaiDecodeOptions = {},
): ParsedBudokaiAsset {
  const warnings: string[] = [];
  let rootFormat: BudokaiRootFormat = 'UNKNOWN';
  const chunks: BudokaiAssetChunk[] = [];
  const textures: DecodedAmtTexture[] = [];
  let amgSlots: BudokaiAmgSlot[] = [];

  if (hasMagic(bytes, 0, '#AMB')) {
    rootFormat = 'AMB';
    const amtTargets: Array<{ offset: number; size: number }> = [];
    const modelTargets: Array<{ kind: 'AMO' | 'AMG'; offset: number; size: number }> = [];
    const visitedAmb = new Set<number>();

    const collectAmb = (base: number, end: number, depth: number) => {
      if (depth > 4 || visitedAmb.has(base)) return;
      visitedAmb.add(base);
      const localChunks = extractAmbChunks(bytes, base, end);
      for (const ch of localChunks) {
        if (depth === 0) chunks.push(ch);
        if (hasMagic(bytes, ch.offset, '#AMT')) {
          amtTargets.push({ offset: ch.offset, size: ch.size });
        } else if (hasMagic(bytes, ch.offset, '#AMO')) {
          modelTargets.push({ kind: 'AMO', offset: ch.offset, size: ch.size });
        } else if (hasMagic(bytes, ch.offset, '#AMG')) {
          modelTargets.push({ kind: 'AMG', offset: ch.offset, size: ch.size });
        } else if (hasMagic(bytes, ch.offset, '#AMB') && ch.offset > base) {
          if (depth > 0) chunks.push(ch);
          collectAmb(ch.offset, ch.offset + ch.size, depth + 1);
        }
      }
    };

    collectAmb(0, bytes.length, 0);

    // 1. Decode all #AMT texture blocks first so model meshes know texture count
    for (const t of amtTargets) {
      textures.push(...decodeAmtBlock(bytes, t.offset, t.size, options, warnings));
    }

    // 2. Decode all #AMO and standalone #AMG blocks
    for (const m of modelTargets) {
      if (m.kind === 'AMO') {
        const decoded = decodeAmoBlock(bytes, m.offset, m.size, textures.length, options, warnings);
        for (const slot of decoded) {
          amgSlots.push({ ...slot, index: amgSlots.length });
        }
      } else {
        const slot = decodeAmgBlock(
          bytes,
          m.offset,
          amgSlots.length,
          m.offset + m.size,
          textures.length,
          options,
        );
        if (slot) amgSlots.push(slot);
      }
    }

    // 3. Deep fallback scan if #AMB header table missed embedded #AMO/#AMG/#AMT blocks
    const hasAnyTris = amgSlots.some((s) => s.totalTriangles > 0);
    if (!hasAnyTris) {
      const scannedModels: Array<{ kind: 'AMO' | 'AMG'; offset: number }> = [];
      for (let p = 0x20; p + 0x20 <= bytes.length; p += 16) {
        if (hasMagic(bytes, p, '#AMO')) {
          scannedModels.push({ kind: 'AMO', offset: p });
        }
      }
      if (scannedModels.length === 0) {
        for (let p = 0x20; p + 0x20 <= bytes.length; p += 16) {
          if (hasMagic(bytes, p, '#AMG')) {
            scannedModels.push({ kind: 'AMG', offset: p });
          }
        }
      }
      if (textures.length === 0) {
        for (let p = 0x20; p + 0x20 <= bytes.length; p += 16) {
          if (hasMagic(bytes, p, '#AMT')) {
            const decoded = decodeAmtBlock(bytes, p, bytes.length - p, options, []);
            if (decoded.length > 0) {
              textures.push(...decoded);
              break;
            }
          }
        }
      }
      for (let i = 0; i < scannedModels.length; i += 1) {
        const entry = scannedModels[i];
        const end = i + 1 < scannedModels.length ? scannedModels[i + 1].offset : bytes.length;
        if (entry.kind === 'AMO') {
          const decoded = decodeAmoBlock(bytes, entry.offset, end - entry.offset, textures.length, options, []);
          for (const slot of decoded) {
            if (slot.totalTriangles > 0) {
              amgSlots.push({ ...slot, index: amgSlots.length });
            }
          }
        } else {
          const slot = decodeAmgBlock(bytes, entry.offset, amgSlots.length, end, textures.length, options);
          if (slot && slot.totalTriangles > 0) {
            amgSlots.push(slot);
          }
        }
      }
    }

    if (!amgSlots.some((s) => s.totalTriangles > 0)) {
      const summary = summarizeChunkTags(chunks);
      if (textures.length > 0) {
        warnings.push(
          `"${sourceName}" é um #AMB só de texturas (#AMT ×${textures.length}, sub-blocos: ${summary}) — sem malha 3D #AMO/#AMG. Abra no Conversor PS2 para extrair os PNGs.`,
        );
      } else {
        warnings.push(
          `"${sourceName}" é um #AMB sem malha 3D #AMO/#AMG (conteúdo detectado: ${summary}). Use o filtro "Só com 3D (#AMO/#AMG)" no Scanner de Blocos.`,
        );
      }
    }
  } else if (hasMagic(bytes, 0, '#AMO')) {
    rootFormat = 'AMO';
    amgSlots = decodeAmoBlock(bytes, 0, bytes.length, 0, options, warnings);
  } else if (hasMagic(bytes, 0, '#AMG')) {
    rootFormat = 'AMG';
    const slot = decodeAmgBlock(bytes, 0, 0, bytes.length, 0, options);
    if (slot) amgSlots = [slot];
  } else if (hasMagic(bytes, 0, '#AMT')) {
    rootFormat = 'AMT';
    textures.push(...decodeAmtBlock(bytes, 0, bytes.length, options, warnings));
  } else {
    warnings.push(
      'Assinatura não reconhecida no início do arquivo (esperado #AMB, #AMO0, #AMG ou #AMT).',
    );
  }

  let totalVertices = 0;
  let totalTriangles = 0;
  for (const slot of amgSlots) {
    totalVertices += slot.totalVertices;
    totalTriangles += slot.totalTriangles;
  }

  return {
    sourceName,
    rootFormat,
    fileSize: bytes.length,
    chunks,
    amgSlots,
    textures,
    warnings,
    hasModel: totalTriangles > 0,
    hasTextures: textures.length > 0,
    totalVertices,
    totalTriangles,
  };
}

const CHAR_BONE_RE =
  /(HEAD|BODY|WAIST|HIP|CHEST|SPINE|SHOULDER|ARM|HAND|LEG|FOOT|NECK|HAIR|CAPE|EYE|FACE|MOUTH|JAW|SKIRT|TAIL|ELBOW|KNEE|WRIST|THIGH|SHIN|FINGER|BROW|EAR|NOSE|MANTLE|BELT|GLOVE|BOOT|PELVIS|TORSO)/i;
const STAGE_NODE_RE =
  /(^STG|_STG|STAGE|^MAP|_MAP|GROUND|FLOOR|SKY|WALL|ROCK|TREE|WATER|CLOUD|RING|ARENA|LAND|HOUSE|HILL|SEA|CLIFF|PILLAR|GRASS|DESERT|NAMEK|ROOF|FIELD|CITY|ROAD|BRIDGE|SUN|MOON|MTN|MOUNT|ISLAND|PLANET|KAI|CHAMBER|BUSH|FENCE|LAMP|BUILDING|TOWER)/i;

/**
 * Classifies a real #AMB/#AMO/#AMG asset as character, stage/arena, or generic object
 * strictly from its real #AMG node/bone table and container size.
 */
export function classifyBudokaiRole(
  nodeNames: string[],
  nodeCount: number,
  fileSize: number,
): BudokaiAssetRole {
  let charHits = 0;
  let stageHits = 0;
  for (const raw of nodeNames) {
    const n = raw.trim();
    if (!n || /^node_\d+$/i.test(n)) continue;
    if (CHAR_BONE_RE.test(n)) charHits += 1;
    if (STAGE_NODE_RE.test(n)) stageHits += 1;
  }
  if (stageHits >= 2 && stageHits >= charHits) return 'stage';
  if (charHits >= 2) return 'character';
  if (stageHits >= 1 && nodeCount <= 12) return 'stage';
  if (charHits >= 1) return 'character';
  if (nodeCount >= 14) return 'character';
  if (nodeCount > 0 && nodeCount <= 6 && fileSize >= 180 * 1024) return 'stage';
  return 'object';
}

export interface BudokaiBuildOptions {
  colorMode?: 'auto' | 'textured' | 'colored' | 'clay';
  frontSideOnly?: boolean;
}

export function buildThreeGroupFromBudokai(
  asset: ParsedBudokaiAsset,
  selectedAmgIndices?: number[],
  renderOpts: BudokaiBuildOptions = {},
): THREE.Group {
  const root = new THREE.Group();
  root.name = asset.sourceName.replace(/\.[^.]+$/, '') || 'budokai_model';

  // Pre-build CanvasTextures for each decoded #AMT texture
  const texMap = new Map<number, THREE.CanvasTexture>();
  const texMetaMap = new Map<number, DecodedAmtTexture>();
  for (const t of asset.textures) {
    texMetaMap.set(t.index, t);
    if (t.isToonRamp) continue; // never use black/grey toon shading ramps as diffuse albedo
    const canvas = document.createElement('canvas');
    canvas.width = t.width;
    canvas.height = t.height;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.putImageData(new ImageData(new Uint8ClampedArray(t.rgba), t.width, t.height), 0, 0);
      const canvasTex = new THREE.CanvasTexture(canvas);
      canvasTex.colorSpace = THREE.SRGBColorSpace;
      canvasTex.flipY = false;
      canvasTex.wrapS = THREE.RepeatWrapping;
      canvasTex.wrapT = THREE.RepeatWrapping;
      canvasTex.needsUpdate = true;
      texMap.set(t.index, canvasTex);
    }
  }

  const hasAnyColorTex = asset.textures.some((t) => !t.isToonRamp && t.hasColor);
  const requestedMode = renderOpts.colorMode ?? 'auto';
  const effectiveMode: 'textured' | 'colored' | 'clay' =
    requestedMode === 'auto'
      ? hasAnyColorTex
        ? 'textured'
        : 'colored'
      : requestedMode;

  const nonEmptySlots = asset.amgSlots.filter((s) => s.totalTriangles > 0);
  const firstSlotWithNodes = nonEmptySlots[0];
  const detectedRole = firstSlotWithNodes
    ? classifyBudokaiRole(
        firstSlotWithNodes.nodeNames,
        firstSlotWithNodes.nodeCount,
        asset.fileSize,
      )
    : 'object';
  const isFullStageDefault = detectedRole === 'stage' && nonEmptySlots.length > 1;
  const wanted =
    selectedAmgIndices && selectedAmgIndices.length > 0
      ? new Set(selectedAmgIndices)
      : new Set(
          nonEmptySlots.length > 0
            ? isFullStageDefault
              ? nonEmptySlots.map((s) => s.index)
              : [
                  nonEmptySlots.reduce((best, cur) =>
                    cur.totalTriangles > best.totalTriangles ? cur : best,
                  ).index,
                ]
            : [],
        );

  // Rich distinct palette for Colored mode / untextured or greyscale PS2 models
  const partPalette = [
    0x60a5fa, 0xf472b6, 0xfbbf24, 0x34d399, 0xa78bfa, 0xf97316, 0x38bdf8, 0xf87171,
    0x4ade80, 0xe879f9, 0xfacc15, 0x2dd4bf, 0x818cf8, 0xfb923c, 0x22d3ee, 0xa3e635,
  ];

  let colorIdx = 0;
  for (const slot of asset.amgSlots) {
    if (!wanted.has(slot.index)) continue;

    const slotGroup = new THREE.Group();
    slotGroup.name = `AMG_${slot.index}`;

    for (const sub of slot.submeshes) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(sub.positions.slice(), 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(sub.normals.slice(), 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(sub.uvs.slice(), 2));
      geo.computeBoundingSphere();

      const rawMeta =
        sub.diffuseTexIndex !== null ? texMetaMap.get(sub.diffuseTexIndex) ?? null : null;
      const ps2Tex =
        sub.diffuseTexIndex !== null && rawMeta && !rawMeta.isToonRamp
          ? texMap.get(sub.diffuseTexIndex) ?? null
          : null;
      const distinctColor = partPalette[colorIdx % partPalette.length];
      colorIdx += 1;

      const usePs2Tex = effectiveMode === 'textured' && ps2Tex !== null;
      const useCutout = Boolean(usePs2Tex && rawMeta?.hasAlphaCutout);

      const mat = new THREE.MeshStandardMaterial({
        name:
          usePs2Tex && sub.diffuseTexIndex !== null
            ? `mat_tex_${sub.diffuseTexIndex}`
            : `mat_${sub.name}`,
        map: usePs2Tex ? ps2Tex : null,
        color:
          effectiveMode === 'clay'
            ? 0xd6dde8
            : usePs2Tex
              ? 0xffffff
              : distinctColor,
        roughness: effectiveMode === 'clay' ? 0.85 : 0.78,
        metalness: 0.0,
        alphaTest: useCutout ? 0.35 : 0,
        transparent: useCutout,
        side: renderOpts.frontSideOnly ? THREE.FrontSide : THREE.DoubleSide,
      });

      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = sub.name;
      // Store alternate visual states so Studio 3D can toggle Colorido / Textura PS2 / Argila live
      mesh.userData.ps2Texture = ps2Tex;
      mesh.userData.ps2Cutout = Boolean(rawMeta?.hasAlphaCutout);
      mesh.userData.partColorHex = distinctColor;
      slotGroup.add(mesh);
    }

    root.add(slotGroup);
  }

  // Ground the model cleanly at Y = 0 and normalize scale (wider target for horizontal maps/stages)
  const box = new THREE.Box3().setFromObject(root);
  if (!box.isEmpty()) {
    const size = new THREE.Vector3();
    box.getSize(size);
    const maxDim = Math.max(size.x, size.y, size.z);
    if (maxDim > 0) {
      const isWideMap = Math.max(size.x, size.z) > size.y * 1.65;
      const targetExtent = isWideMap ? 20 : 3.2;
      const scale = targetExtent / maxDim;
      root.scale.setScalar(scale);
      root.updateMatrixWorld(true);
      const scaledBox = new THREE.Box3().setFromObject(root);
      const center = new THREE.Vector3();
      scaledBox.getCenter(center);
      root.position.set(-center.x, -scaledBox.min.y, -center.z);
    }
  }

  root.userData.ps2EffectiveColorMode = effectiveMode;
  root.userData.ps2HasColorTex = hasAnyColorTex;
  root.userData.ps2TexCount = asset.textures.length;
  root.userData.ps2ColorTexCount = asset.textures.filter((t) => !t.isToonRamp && t.hasColor).length;
  root.userData.ps2AmgSlotCount = asset.amgSlots.length;
  root.userData.ps2Role = detectedRole;
  return root;
}

export function exportBudokaiToGlb(group: THREE.Object3D): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const exporter = new GLTFExporter();
    exporter.parse(
      group,
      (result) => {
        if (result instanceof ArrayBuffer) {
          resolve(new Blob([result], { type: 'model/gltf-binary' }));
        } else {
          resolve(
            new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' }),
          );
        }
      },
      (err) => {
        reject(err instanceof Error ? err : new Error(String(err)));
      },
      { binary: true },
    );
  });
}

function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(',')[1] ?? '';
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export async function exportBudokaiToObjZip(
  asset: ParsedBudokaiAsset,
  selectedAmgIndices?: number[],
): Promise<Blob> {
  const zip = new JSZip();
  const baseName = asset.sourceName.replace(/\.[^.]+$/, '') || 'modelo_ps2';
  const mtlName = `${baseName}.mtl`;
  const wanted =
    selectedAmgIndices && selectedAmgIndices.length > 0
      ? new Set(selectedAmgIndices)
      : new Set(asset.amgSlots.slice(0, 1).map((s) => s.index));

  const texByIdx = new Map<number, DecodedAmtTexture>();
  for (const t of asset.textures) {
    texByIdx.set(t.index, t);
  }

  const objLines: string[] = [
    `# Exportado por jogodo-ps2 Conversor PS2 (${asset.sourceName})`,
    `mtllib ${mtlName}`,
    '',
  ];
  const mtlLines: string[] = [`# Materiais de ${asset.sourceName}`, ''];
  const writtenMaterials = new Set<string>();

  let vOffset = 1;
  for (const slot of asset.amgSlots) {
    if (!wanted.has(slot.index)) continue;

    for (const sub of slot.submeshes) {
      const tex = sub.diffuseTexIndex !== null ? texByIdx.get(sub.diffuseTexIndex) : undefined;
      const matName = tex ? `tex_${String(tex.index).padStart(2, '0')}` : `mat_${sub.name}`;

      if (!writtenMaterials.has(matName)) {
        writtenMaterials.add(matName);
        mtlLines.push(`newmtl ${matName}`);
        mtlLines.push('Ka 0.25 0.25 0.25');
        mtlLines.push('Kd 1.00 1.00 1.00');
        mtlLines.push('Ks 0.10 0.10 0.10');
        mtlLines.push('Ns 16.0');
        mtlLines.push('d 1.0');
        if (tex) {
          const texFile = `tex_${String(tex.index).padStart(2, '0')}.png`;
          mtlLines.push(`map_Kd ${texFile}`);
          zip.file(texFile, dataUrlToUint8Array(tex.dataUrl));
        }
        mtlLines.push('');
      }

      objLines.push(`o ${sub.name}`);
      objLines.push(`usemtl ${matName}`);

      const count = sub.positions.length / 3;
      for (let i = 0; i < count; i += 1) {
        const x = sub.positions[i * 3];
        const y = sub.positions[i * 3 + 1];
        const z = sub.positions[i * 3 + 2];
        objLines.push(`v ${x.toFixed(5)} ${y.toFixed(5)} ${z.toFixed(5)}`);
      }
      for (let i = 0; i < count; i += 1) {
        const u = sub.uvs[i * 2];
        const v = 1 - sub.uvs[i * 2 + 1]; // OBJ uses bottom-left origin
        objLines.push(`vt ${u.toFixed(5)} ${v.toFixed(5)}`);
      }
      for (let i = 0; i < count; i += 1) {
        const nx = sub.normals[i * 3];
        const ny = sub.normals[i * 3 + 1];
        const nz = sub.normals[i * 3 + 2];
        objLines.push(`vn ${nx.toFixed(5)} ${ny.toFixed(5)} ${nz.toFixed(5)}`);
      }
      for (let i = 0; i + 2 < count; i += 3) {
        const a = vOffset + i;
        const b = vOffset + i + 1;
        const c = vOffset + i + 2;
        objLines.push(`f ${a}/${a}/${a} ${b}/${b}/${b} ${c}/${c}/${c}`);
      }
      objLines.push('');
      vOffset += count;
    }
  }

  zip.file(`${baseName}.obj`, objLines.join('\n'));
  zip.file(mtlName, mtlLines.join('\n'));

  return zip.generateAsync({ type: 'blob' });
}

export async function exportTexturesZip(
  textures: DecodedAmtTexture[],
  baseName: string,
): Promise<Blob> {
  const zip = new JSZip();
  const safeBase = baseName.replace(/\.[^.]+$/, '') || 'texturas';
  for (const t of textures) {
    const label = t.isToonRamp ? '_toon' : '';
    const filename = `${safeBase}_tex_${String(t.index).padStart(2, '0')}_${t.width}x${t.height}${label}.png`;
    zip.file(filename, dataUrlToUint8Array(t.dataUrl));
  }
  return zip.generateAsync({ type: 'blob' });
}
