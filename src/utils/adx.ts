export interface AdxInfo {
  version: number;
  channels: number;
  sampleRate: number;
  totalSamples: number;
  durationSec: number;
  loopEnabled: boolean;
  frameSize: number;
  blockSamples: number;
  dataOffset: number;
}

export interface DecodedAdx {
  info: AdxInfo;
  wavBlob: Blob;
}

function writeAscii(view: DataView, offset: number, text: string) {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

export function parseAdxHeader(bytes: Uint8Array): AdxInfo {
  if (bytes.length < 24) {
    throw new Error('Arquivo ADX muito pequeno.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint16(0, false);
  if (magic !== 0x8000) {
    throw new Error('Assinatura ADX inválida (esperado 0x8000).');
  }

  const copyrightOffset = view.getUint16(2, false);
  const dataOffset = copyrightOffset + 4;
  const encodingType = view.getUint8(4);
  const frameSize = view.getUint8(5);
  const bitDepth = view.getUint8(6);
  const channels = view.getUint8(7);
  const sampleRate = view.getUint32(8, false);
  const totalSamples = view.getUint32(12, false);
  const version = view.getUint8(18);

  if (encodingType !== 3 && encodingType !== 4) {
    throw new Error(`Codificação ADX não suportada (tipo ${encodingType}).`);
  }
  if (bitDepth !== 4 || frameSize !== 18) {
    throw new Error(`Formato de frame ADX não suportado (${bitDepth}-bit, ${frameSize} bytes).`);
  }
  if (channels < 1 || channels > 2 || sampleRate < 4000 || sampleRate > 96000) {
    throw new Error('Cabeçalho ADX com parâmetros de áudio inválidos.');
  }
  if (dataOffset >= bytes.length) {
    throw new Error('Offset de dados ADX além do final do arquivo.');
  }

  const blockSamples = (frameSize - 2) * 2; // 32 samples per 18-byte frame
  const loopOffset = version === 4 ? 0x24 : 0x18;
  const loopEnabled =
    bytes.length >= loopOffset + 4 && view.getUint32(loopOffset, false) !== 0;

  return {
    version,
    channels,
    sampleRate,
    totalSamples,
    durationSec: sampleRate > 0 ? totalSamples / sampleRate : 0,
    loopEnabled,
    frameSize,
    blockSamples,
    dataOffset,
  };
}

function computeAdxCoeffs(highpassFreq: number, sampleRate: number): [number, number] {
  const sqrt2 = Math.SQRT2;
  const z = Math.cos((2 * Math.PI * highpassFreq) / sampleRate);
  const a = sqrt2 - z;
  const b = sqrt2 - 1;
  const c = (a - Math.sqrt((a + b) * (a - b))) / b;
  const coef1 = Math.floor(c * 8192);
  const coef2 = Math.floor(c * c * -4096);
  return [coef1, coef2];
}

function clamp16(val: number): number {
  if (val > 32767) return 32767;
  if (val < -32768) return -32768;
  return val | 0;
}

/**
 * Decodes CRI ADX 4-bit ADPCM into a standard PCM16 WAV Blob playable in any browser.
 */
export function decodeAdxToWav(bytes: Uint8Array, maxSeconds = 60): DecodedAdx {
  const info = parseAdxHeader(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const highpassFreq = bytes.length >= 18 ? view.getUint16(16, false) || 500 : 500;
  const [coef1, coef2] = computeAdxCoeffs(highpassFreq, info.sampleRate);

  const maxSamples = Math.min(info.totalSamples, info.sampleRate * maxSeconds);
  const totalBytes = bytes.length - info.dataOffset;
  const maxFramesPerChannel = Math.floor(totalBytes / (info.frameSize * info.channels));
  const targetSamples = Math.min(maxSamples, maxFramesPerChannel * info.blockSamples);

  const channelsOut: Int16Array[] = Array.from(
    { length: info.channels },
    () => new Int16Array(targetSamples),
  );
  const hist1 = new Int32Array(info.channels);
  const hist2 = new Int32Array(info.channels);

  let pos = info.dataOffset;
  let written = 0;

  while (written < targetSamples && pos + info.frameSize * info.channels <= bytes.length) {
    for (let ch = 0; ch < info.channels; ch += 1) {
      const scaleRaw = view.getUint16(pos, false);
      const scale = scaleRaw + 1;
      pos += 2;

      const out = channelsOut[ch];
      for (let i = 0; i < 16; i += 1) {
        const packed = bytes[pos++];
        for (let nibIdx = 0; nibIdx < 2; nibIdx += 1) {
          const sampleIndex = written + i * 2 + nibIdx;
          if (sampleIndex >= targetSamples) continue;

          let nibble = nibIdx === 0 ? (packed >> 4) & 0x0f : packed & 0x0f;
          if (nibble >= 8) nibble -= 16;

          const predicted = (coef1 * hist1[ch] + coef2 * hist2[ch]) >> 12;
          const sample = clamp16(nibble * scale + predicted);

          hist2[ch] = hist1[ch];
          hist1[ch] = sample;
          out[sampleIndex] = sample;
        }
      }
    }
    written += info.blockSamples;
  }

  // Encode interleaved PCM16 WAV
  const dataByteLen = targetSamples * info.channels * 2;
  const wavBuf = new ArrayBuffer(44 + dataByteLen);
  const wavView = new DataView(wavBuf);

  writeAscii(wavView, 0, 'RIFF');
  wavView.setUint32(4, 36 + dataByteLen, true);
  writeAscii(wavView, 8, 'WAVE');
  writeAscii(wavView, 12, 'fmt ');
  wavView.setUint32(16, 16, true); // PCM chunk size
  wavView.setUint16(20, 1, true); // PCM format
  wavView.setUint16(22, info.channels, true);
  wavView.setUint32(24, info.sampleRate, true);
  wavView.setUint32(28, info.sampleRate * info.channels * 2, true);
  wavView.setUint16(32, info.channels * 2, true);
  wavView.setUint16(34, 16, true);
  writeAscii(wavView, 36, 'data');
  wavView.setUint32(40, dataByteLen, true);

  let outOffset = 44;
  for (let i = 0; i < targetSamples; i += 1) {
    for (let ch = 0; ch < info.channels; ch += 1) {
      wavView.setInt16(outOffset, channelsOut[ch][i], true);
      outOffset += 2;
    }
  }

  return {
    info,
    wavBlob: new Blob([wavBuf], { type: 'audio/wav' }),
  };
}
