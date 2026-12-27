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

export function buildCompressionPreset(
  type: MediaType,
  targetExtension: string,
  settings: StonePressSettings
): string {
  const ext = targetExtension.toLowerCase();
  if (type === "audio") {
    const bitrate =
      ext === "m4a"
        ? settings.audioBitrateM4a
        : ext === "opus"
          ? settings.audioBitrateOpus
          : settings.audioBitrateMp3;
    const channels = settings.audioMono ? "mono" : "stereo";
    return `${ext}:${bitrate}k:${channels}`;
  }

  if (type === "image") {
    const quality = Number(settings.imageQuality.toFixed(2));
    const parts = [`img`, settings.imageEngine, `q${quality}`];
    if (ext === "webp" && settings.convertImagesToWebp) {
      parts.push("webp");
    }
    if (settings.imageMaxWidth > 0 || settings.imageMaxHeight > 0) {
      parts.push(`${settings.imageMaxWidth}x${settings.imageMaxHeight}`);
    }
    return parts.join(":");
  }

  if (type === "video" && ext === "webm") {
    const q = Math.min(40, Math.max(18, Math.round(settings.videoQuality)));
    const vp9Crf = Math.min(45, Math.max(20, Math.round(q + 4)));
    return `vid:webm:vp9:crf${vp9Crf}:opus${settings.videoAudioBitrate}k`;
  }

  return `vid:crf${Math.round(settings.videoQuality)}:a${settings.videoAudioBitrate}k`;
}

export const DEFAULT_SETTINGS: StonePressSettings = {
  imageEngine: "canvas",
  imageQuality: 0.75,
  imageMaxWidth: 0,
  imageMaxHeight: 0,
  convertImagesToWebp: false,

  ffmpegPath: "",
  videoEncoder: "auto",
  vaapiDevice: "",
  videoQuality: 28,
  videoAudioBitrate: 128,

  audioBitrateM4a: 64,
  audioBitrateOpus: 32,
  audioBitrateMp3: 64,
  audioMono: true,
  convertWavToMp3: true,

  autoCompressOnAdd: false,
  autoCompressImages: true,
  autoCompressVideos: false,
  autoCompressAudio: false,
  autoCompressDelayMs: 1000,
  autoCompressShowNotice: true,

  enableBackup: true,
  backupFolder: ".trash",
  skipIfAlreadyBackedUp: true,
  skipIfLarger: true,
  trackCompressionHistory: true,
  excludeFolders: [".trash"],
};
