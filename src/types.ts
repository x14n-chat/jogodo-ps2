export type ModuleCategory = 'audio' | 'storage' | 'input' | 'streaming';

export interface SystemCnfEntry {
  key: string;
  value: string;
  description: string;
}

export interface SystemCnfData {
  raw: string;
  entries: SystemCnfEntry[];
  bootExecutable: string;
  version: string;
  videoMode: string;
}

export interface CacheEntry {
  path: string;
  filename: string;
  extension: string;
  kind: 'archive' | 'video' | 'other';
  description: string;
  ignoredByGit: boolean;
  presentInRepo: boolean;
}

export interface ElfSectionInfo {
  index: number;
  name: string;
  type: number;
  typeName: string;
  offset: number;
  size: number;
  address: number;
}

export interface IrxModuleSummary {
  name: string;
  baseName: string;
  size: number;
  sha256: string;
  category: ModuleCategory;
  role: string;
  iopName: string | null;
  iopVersion: string | null;
  sdkTag: string | null;
  eTypeHex: string;
  eTypeLabel: string;
  eMachineLabel: string;
  eEntryHex: string;
  sectionCount: number;
  dependencies: string[];
  usedBy: string[];
}

export interface IrxModuleDetail extends IrxModuleSummary {
  relativePath: string;
  elfMagicHex: string;
  isValidElf: boolean;
  isLittleEndian: boolean;
  elfClass: string;
  sections: ElfSectionInfo[];
  strings: string[];
  hexOffset: number;
  hexLength: number;
  hexLines: Array<{
    offset: string;
    bytes: string[];
    ascii: string;
  }>;
}

export interface GitignoreRule {
  raw: string;
  comment?: boolean;
  pattern?: string;
}

export interface DiscOverviewResponse {
  repoName: string;
  discTitle: string;
  discFolder: string;
  regionLabel: string;
  totalModuleBytes: number;
  systemCnf: SystemCnfData;
  cacheEntries: CacheEntry[];
  modules: IrxModuleSummary[];
  gitignoreRaw: string;
  gitignoreRules: GitignoreRule[];
  readmeRaw: string;
  missingAssets: Array<{
    name: string;
    reason: string;
  }>;
}
