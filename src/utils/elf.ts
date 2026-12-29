export interface ClientElfInfo {
  isValidElf: boolean;
  elfClass: string;
  endianness: string;
  eTypeHex: string;
  eTypeLabel: string;
  eMachineLabel: string;
  eEntryHex: string;
  programHeaders: number;
  sectionHeaders: number;
  sdkTag: string | null;
}

export function parseClientElfHeader(bytes: Uint8Array): ClientElfInfo | null {
  if (bytes.length < 52) return null;
  if (bytes[0] !== 0x7f || bytes[1] !== 0x45 || bytes[2] !== 0x4c || bytes[3] !== 0x46) {
    return null;
  }

  const elfClass = bytes[4] === 1 ? 'ELF32' : bytes[4] === 2 ? 'ELF64' : 'Outro';
  const isLE = bytes[5] === 1;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  const eType = view.getUint16(16, isLE);
  const eMachine = view.getUint16(18, isLE);
  const eEntry = view.getUint32(24, isLE);
  const ePhnum = view.getUint16(44, isLE);
  const eShnum = view.getUint16(48, isLE);

  const eTypeLabel =
    eType === 2
      ? 'Executável PS2 EE (ELF)'
      : eType === 0xff80
        ? 'Módulo PS2 IOP Relocatable (IRX)'
        : `Tipo 0x${eType.toString(16).toUpperCase()}`;

  const eMachineLabel =
    eMachine === 8
      ? eType === 0xff80
        ? 'MIPS R3000A (IOP)'
        : 'MIPS R5900 (Emotion Engine)'
      : `Arquitetura ${eMachine}`;

  // Scan loaded buffer slice for Sony SDK tags ("PsII...")
  let sdkTag: string | null = null;
  let cur = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const c = bytes[i];
    if (c >= 32 && c <= 126) {
      cur += String.fromCharCode(c);
    } else {
      if (cur.startsWith('PsII') && cur.length >= 8) {
        sdkTag = cur.trim();
        break;
      }
      cur = '';
    }
  }

  return {
    isValidElf: true,
    elfClass,
    endianness: isLE ? 'Little Endian' : 'Big Endian',
    eTypeHex: `0x${eType.toString(16).toUpperCase().padStart(4, '0')}`,
    eTypeLabel,
    eMachineLabel,
    eEntryHex: `0x${eEntry.toString(16).toUpperCase().padStart(8, '0')}`,
    programHeaders: ePhnum,
    sectionHeaders: eShnum,
    sdkTag,
  };
}
