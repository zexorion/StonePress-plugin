import { MediaType, StonePressSettings } from "./types";

export const IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp"]);
export const VIDEO_EXTENSIONS = new Set(["mp4", "mov", "mkv", "webm"]);
export const AUDIO_EXTENSIONS = new Set(["m4a", "opus", "mp3", "wav"]);

export const ALL_MEDIA_EXTENSIONS = new Set([
  ...IMAGE_EXTENSIONS,
  ...VIDEO_EXTENSIONS,
  ...AUDIO_EXTENSIONS,
]);

export function getMediaType(extension: string): MediaType | null {
  const ext = extension.toLowerCase();
  if (IMAGE_EXTENSIONS.has(ext)) return "image";
  if (VIDEO_EXTENSIONS.has(ext)) return "video";
  if (AUDIO_EXTENSIONS.has(ext)) return "audio";
  return null;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const DEFAULT_SETTINGS: StonePressSettings = {
  imageEngine: "canvas",
  imageQuality: 0.75,
  imageMaxWidth: 0,
  imageMaxHeight: 0,
  convertImagesToWebp: false,

  ffmpegPath: "",
  videoEncoder: "auto",
  videoQuality: 28,
  videoAudioBitrate: 128,

  audioBitrateM4a: 64,
  audioBitrateOpus: 32,
  audioBitrateMp3: 64,
  audioMono: true,
  convertWavToMp3: true,

  enableBackup: true,
  backupFolder: ".trash",
  skipIfAlreadyBackedUp: true,
  skipIfLarger: true,
  excludeFolders: [".trash"],
};
