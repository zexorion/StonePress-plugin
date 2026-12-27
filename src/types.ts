import { TFile } from "obsidian";

export type MediaType = "image" | "video" | "audio";

export type ImageEngine = "canvas" | "ffmpeg";

export type VideoEncoder =
  | "auto"
  | "libx264"
  | "h264_nvenc"
  | "h264_vaapi"
  | "h264_videotoolbox";

export interface StonePressSettings {
  // Images
  imageEngine: ImageEngine;
  imageQuality: number;
  imageMaxWidth: number;
  imageMaxHeight: number;
  convertImagesToWebp: boolean;

  // Videos
  ffmpegPath: string;
  videoEncoder: VideoEncoder;
  vaapiDevice: string;
  videoQuality: number;
  videoAudioBitrate: number;

  // Audio
  audioBitrateM4a: number;
  audioBitrateOpus: number;
  audioBitrateMp3: number;
  audioMono: boolean;
  convertWavToMp3: boolean;

  // Automation
  autoCompressOnAdd: boolean;
  autoCompressImages: boolean;
  autoCompressVideos: boolean;
  autoCompressAudio: boolean;
  autoCompressDelayMs: number;
  autoCompressShowNotice: boolean;

  // Backup & Safety
  enableBackup: boolean;
  backupFolder: string;
  skipIfAlreadyBackedUp: boolean;
  skipIfLarger: boolean;
  trackCompressionHistory: boolean;
  excludeFolders: string[];
}

export interface CompressionHistoryEntry {
  hash: string;
  size: number;
  mtime: number;
  originalBytes: number;
  compressedAt: string;
  preset: string;
  count: number;
}

export interface CompressionHistoryIndex {
  version: 1;
  entries: Record<string, CompressionHistoryEntry>;
}

export type CompressedSource = "history" | "backup";

export interface HistoryLookupResult {
  alreadyCompressed: boolean;
  source?: CompressedSource;
  entry?: CompressionHistoryEntry;
}

export interface HistoryStats {
  count: number;
  bytes: number;
}

export interface ImportBackupsResult {
  imported: number;
  skipped: number;
}

export interface MediaItem {
  file: TFile;
  type: MediaType;
  size: number;
  alreadyCompressed?: boolean;
  historyEntry?: CompressionHistoryEntry;
  compressedSource?: CompressedSource;
  forceRecompress?: boolean;
}

export type CompressionStatus = "compressed" | "skipped" | "failed";

export interface CompressionResult {
  file: TFile;
  status: CompressionStatus;
  originalBytes: number;
  newBytes: number;
  reason?: string;
  backupFolderLabel?: string;
  newPath?: string;
}

export interface BatchProgress {
  current: number;
  total: number;
  currentFile: string;
  compressed: number;
  skipped: number;
  failed: number;
}

export interface BatchSummary {
  compressed: number;
  skipped: number;
  failed: number;
  cancelled: boolean;
  totalOriginalBytes: number;
  totalNewBytes: number;
  backupFolders: string[];
  errors: string[];
  skipReasons?: Record<string, number>;
  skippedPngNotSmaller?: number;
}
