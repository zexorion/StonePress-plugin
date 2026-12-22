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
  videoQuality: number;
  videoAudioBitrate: number;

  // Audio
  audioBitrateM4a: number;
  audioBitrateOpus: number;
  audioBitrateMp3: number;
  audioMono: boolean;
  convertWavToMp3: boolean;

  // Backup & Safety
  enableBackup: boolean;
  backupFolder: string;
  skipIfAlreadyBackedUp: boolean;
  skipIfLarger: boolean;
  excludeFolders: string[];
}

export interface MediaItem {
  file: TFile;
  type: MediaType;
  size: number;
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
}
