import { spawn } from "child_process";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { MediaType, StonePressSettings, VideoEncoder } from "../types";

export interface FfmpegDiskOutput {
  outputPath: string;
  targetExtension: string;
  sizeBytes: number;
  cleanup: () => Promise<void>;
}

interface NodeReadable {
  on(event: "data", listener: (chunk: Uint8Array) => void): void;
}

interface NodeChildProcess {
  stdout: NodeReadable;
  stderr: NodeReadable;
  kill(signal?: string): boolean;
  on(event: "error", listener: (err: unknown) => void): void;
  on(event: "close", listener: (code: number | null) => void): void;
}

type NodeSpawnFn = (
  command: string,
  args: string[],
  options: { windowsHide: boolean }
) => NodeChildProcess;

interface NodeFsPromises {
  mkdtemp(prefix: string): Promise<string>;
  stat(filePath: string): Promise<{ size: number }>;
  rm(targetPath: string, options: { recursive: boolean; force: boolean }): Promise<void>;
}

interface NodeOs {
  tmpdir(): string;
}

interface NodePath {
  join(...paths: string[]): string;
}

const nodeSpawn = spawn as unknown as NodeSpawnFn;
const nodeFs = fs as unknown as NodeFsPromises;
const nodeOs = os as unknown as NodeOs;
const nodePath = path as unknown as NodePath;

export interface FfmpegTestResult {
  ok: boolean;
  version?: string;
  availableEncoders: string[];
  error?: string;
}

const KNOWN_HW_ENCODERS: VideoEncoder[] = [
  "h264_nvenc",
  "h264_videotoolbox",
  "h264_vaapi",
];

export function resolveFfmpegBinary(customPath: string): string {
  const trimmed = customPath.trim();
  return trimmed.length > 0 ? trimmed : "ffmpeg";
}

function runProcess(
  binary: string,
  args: string[],
  signal?: AbortSignal
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = nodeSpawn(binary, args, { windowsHide: true });
    const decoder = new TextDecoder();
    let stdout = "";
    let stderr = "";

    const onAbort = () => {
      child.kill("SIGTERM");
    };

    if (signal) {
      if (signal.aborted) {
        child.kill("SIGTERM");
        reject(new Error("Cancelled"));
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    child.stdout.on("data", (chunk: Uint8Array) => {
      stdout += decoder.decode(chunk, { stream: true });
    });

    child.stderr.on("data", (chunk: Uint8Array) => {
      stderr += decoder.decode(chunk, { stream: true });
    });

    child.on("error", (err: unknown) => {
      signal?.removeEventListener("abort", onAbort);
      reject(err instanceof Error ? err : new Error(String(err)));
    });

    child.on("close", (code: number | null) => {
      signal?.removeEventListener("abort", onAbort);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

export async function testFfmpeg(customPath: string): Promise<FfmpegTestResult> {
  const binary = resolveFfmpegBinary(customPath);
  try {
    const verRes = await runProcess(binary, ["-version"]);
    if (verRes.code !== 0) {
      return {
        ok: false,
        availableEncoders: [],
        error: verRes.stderr.trim() || `FFmpeg exited with code ${verRes.code}`,
      };
    }

    const firstLine = verRes.stdout.split(/\r?\n/)[0]?.trim() ?? "FFmpeg detected";
    const encRes = await runProcess(binary, ["-hide_banner", "-encoders"]);
    const availableEncoders: string[] = [];

    for (const enc of ["libx264", ...KNOWN_HW_ENCODERS]) {
      if (encRes.stdout.includes(enc)) {
        availableEncoders.push(enc);
      }
    }

    return {
      ok: true,
      version: firstLine,
      availableEncoders,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      availableEncoders: [],
      error: `FFmpeg not found (${message}). Install FFmpeg or set a custom path in settings.`,
    };
  }
}

function buildVideoEncoderArgs(
  encoder: Exclude<VideoEncoder, "auto">,
  quality: number
): string[] {
  const q = Math.min(40, Math.max(18, Math.round(quality)));
  switch (encoder) {
    case "h264_nvenc":
      return ["-c:v", "h264_nvenc", "-rc", "constqp", "-qp", String(q), "-pix_fmt", "yuv420p"];
    case "h264_videotoolbox":
      return ["-c:v", "h264_videotoolbox", "-q:v", String(Math.max(1, 100 - q * 2)), "-pix_fmt", "yuv420p"];
    case "h264_vaapi":
      return ["-c:v", "h264_vaapi", "-qp", String(q)];
    case "libx264":
    default:
      return ["-c:v", "libx264", "-crf", String(q), "-preset", "medium", "-pix_fmt", "yuv420p"];
  }
}

function buildImageArgs(
  targetExt: string,
  settings: StonePressSettings
): string[] {
  const args: string[] = [];
  if (settings.imageMaxWidth > 0 || settings.imageMaxHeight > 0) {
    const w = settings.imageMaxWidth > 0 ? settings.imageMaxWidth : -2;
    const h = settings.imageMaxHeight > 0 ? settings.imageMaxHeight : -2;
    args.push(
      "-vf",
      `scale='min(${w === -2 ? "iw" : w},iw)':'min(${h === -2 ? "ih" : h},ih)':force_original_aspect_ratio=decrease`
    );
  }

  if (targetExt === "webp") {
    const q = Math.round(Math.min(1, Math.max(0.1, settings.imageQuality)) * 100);
    args.push("-c:v", "libwebp", "-quality", String(q));
  } else {
    // Map 0.1..1.0 to FFmpeg q:v 31..2
    const qv = Math.max(2, Math.min(31, Math.round(31 - settings.imageQuality * 29)));
    args.push("-q:v", String(qv));
  }

  return args;
}

function buildAudioArgs(
  targetExt: string,
  settings: StonePressSettings
): string[] {
  const args: string[] = [];
  switch (targetExt) {
    case "m4a":
      args.push("-c:a", "aac", "-b:a", `${settings.audioBitrateM4a}k`);
      break;
    case "opus":
      args.push("-c:a", "libopus", "-b:a", `${settings.audioBitrateOpus}k`);
      break;
    case "mp3":
    default:
      args.push("-c:a", "libmp3lame", "-b:a", `${settings.audioBitrateMp3}k`);
      break;
  }

  if (settings.audioMono) {
    args.push("-ac", "1");
  }
  return args;
}

export async function compressWithFfmpeg(
  inputDiskPath: string,
  sourceExtension: string,
  mediaType: MediaType,
  settings: StonePressSettings,
  signal?: AbortSignal
): Promise<FfmpegDiskOutput> {
  const binary = resolveFfmpegBinary(settings.ffmpegPath);
  const srcExt = sourceExtension.toLowerCase();

  let targetExtension = srcExt;
  if (
    mediaType === "image" &&
    settings.convertImagesToWebp &&
    (srcExt === "jpg" || srcExt === "jpeg" || srcExt === "png")
  ) {
    targetExtension = "webp";
  } else if (mediaType === "audio" && srcExt === "wav") {
    targetExtension = "mp3";
  }

  const tmpDir = await nodeFs.mkdtemp(nodePath.join(nodeOs.tmpdir(), "stonepress-"));
  const outputPath = nodePath.join(tmpDir, `output.${targetExtension}`);
  const cleanup = () =>
    nodeFs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);

  try {
    if (mediaType === "video") {
      const encodersToTry: Exclude<VideoEncoder, "auto">[] =
        settings.videoEncoder === "auto"
          ? ["h264_nvenc", "h264_videotoolbox", "h264_vaapi", "libx264"]
          : settings.videoEncoder === "libx264"
            ? ["libx264"]
            : [settings.videoEncoder, "libx264"];

      let lastError = "Video compression failed.";
      for (const encoder of encodersToTry) {
        const args = [
          "-y",
          "-loglevel",
          "error",
          "-i",
          inputDiskPath,
          ...buildVideoEncoderArgs(encoder, settings.videoQuality),
          "-movflags",
          "+faststart",
          "-c:a",
          "aac",
          "-b:a",
          `${settings.videoAudioBitrate}k`,
          outputPath,
        ];

        const res = await runProcess(binary, args, signal);
        if (res.code === 0) {
          const fileStat = await nodeFs.stat(outputPath);
          return {
            outputPath,
            targetExtension,
            sizeBytes: fileStat.size,
            cleanup,
          };
        }
        lastError = res.stderr.trim() || `FFmpeg exited with code ${res.code}`;
        if (signal?.aborted) {
          throw new Error("Cancelled");
        }
      }
      throw new Error(lastError);
    }

    const mediaArgs =
      mediaType === "image"
        ? buildImageArgs(targetExtension, settings)
        : buildAudioArgs(targetExtension, settings);

    const args = [
      "-y",
      "-loglevel",
      "error",
      "-i",
      inputDiskPath,
      ...mediaArgs,
      outputPath,
    ];

    const res = await runProcess(binary, args, signal);
    if (res.code !== 0) {
      throw new Error(res.stderr.trim() || `FFmpeg exited with code ${res.code}`);
    }

    const fileStat = await nodeFs.stat(outputPath);
    return {
      outputPath,
      targetExtension,
      sizeBytes: fileStat.size,
      cleanup,
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}
