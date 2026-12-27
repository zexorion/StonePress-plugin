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
  access(filePath: string, mode?: number): Promise<void>;
  readdir(dirPath: string): Promise<string[]>;
}

interface NodeOs {
  tmpdir(): string;
  homedir(): string;
  platform(): string;
}

interface NodePath {
  join(...paths: string[]): string;
}

interface NodeProcessLike {
  env?: Record<string, string | undefined>;
}

const nodeSpawn = spawn as unknown as NodeSpawnFn;
const nodeFs = fs as unknown as NodeFsPromises;
const nodeOs = os as unknown as NodeOs;
const nodePath = path as unknown as NodePath;

export interface FfmpegTestResult {
  ok: boolean;
  detectedPath?: string;
  version?: string;
  availableEncoders: string[];
  vaapiStatus?: string;
  error?: string;
}

const KNOWN_HW_ENCODERS: VideoEncoder[] = [
  "h264_nvenc",
  "h264_videotoolbox",
  "h264_vaapi",
];

const DETECTABLE_ENCODERS: string[] = [
  "libx264",
  ...KNOWN_HW_ENCODERS,
  "libvpx-vp9",
  "libopus",
];

export function resolveFfmpegBinary(customPath: string): string {
  const trimmed = customPath.trim();
  return trimmed.length > 0 ? trimmed : "ffmpeg";
}

export function getCandidateFfmpegPaths(
  platform?: string,
  env?: Record<string, string | undefined>,
  homeDir?: string
): string[] {
  const currentPlatform = platform ?? nodeOs.platform();
  const procEnv =
    env ??
    (typeof process !== "undefined"
      ? (process as unknown as NodeProcessLike).env ?? {}
      : {});
  const home = homeDir ?? nodeOs.homedir();

  const candidates: string[] = ["ffmpeg"];

  if (currentPlatform === "darwin") {
    candidates.push(
      "/opt/homebrew/bin/ffmpeg",
      "/usr/local/bin/ffmpeg",
      "/opt/local/bin/ffmpeg"
    );
  } else if (currentPlatform === "win32") {
    candidates.push("C:\\ffmpeg\\bin\\ffmpeg.exe");
    if (procEnv.LOCALAPPDATA) {
      candidates.push(
        `${procEnv.LOCALAPPDATA}\\Microsoft\\WinGet\\Links\\ffmpeg.exe`
      );
    }
    const userProfile = procEnv.USERPROFILE || home;
    if (userProfile) {
      candidates.push(`${userProfile}\\scoop\\shims\\ffmpeg.exe`);
    }
    candidates.push("C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe");
  } else if (currentPlatform === "linux") {
    candidates.push(
      "/usr/bin/ffmpeg",
      "/usr/local/bin/ffmpeg",
      "/snap/bin/ffmpeg"
    );
    if (home) {
      candidates.push(nodePath.join(home, ".local", "bin", "ffmpeg"));
    }
  }

  return Array.from(new Set(candidates));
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

async function probeFfmpegVersion(
  binary: string
): Promise<{ ok: boolean; version?: string; error?: string }> {
  try {
    const verRes = await runProcess(binary, ["-version"]);
    if (verRes.code !== 0) {
      return {
        ok: false,
        error: verRes.stderr.trim() || `FFmpeg exited with code ${verRes.code}`,
      };
    }
    const firstLine =
      verRes.stdout.split(/\r?\n/)[0]?.trim() ?? "FFmpeg detected";
    return { ok: true, version: firstLine };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: message };
  }
}

async function fileExistsOnDisk(filePath: string): Promise<boolean> {
  try {
    await nodeFs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function detectFfmpegBinary(
  customPath: string
): Promise<string | null> {
  const trimmed = customPath.trim();
  if (trimmed.length > 0) {
    const probe = await probeFfmpegVersion(trimmed);
    return probe.ok ? trimmed : null;
  }

  for (const candidate of getCandidateFfmpegPaths()) {
    if (candidate !== "ffmpeg" && !(await fileExistsOnDisk(candidate))) {
      continue;
    }
    const probe = await probeFfmpegVersion(candidate);
    if (probe.ok) {
      return candidate;
    }
  }

  return null;
}

export async function testFfmpeg(
  customPath: string,
  vaapiDevice?: string
): Promise<FfmpegTestResult> {
  const trimmed = customPath.trim();
  let detectedBinary: string | null = null;
  let version: string | undefined;
  let lastError: string | undefined;

  if (trimmed.length > 0) {
    const probe = await probeFfmpegVersion(trimmed);
    if (probe.ok) {
      detectedBinary = trimmed;
      version = probe.version;
    } else {
      lastError = probe.error;
    }
  } else {
    for (const candidate of getCandidateFfmpegPaths()) {
      if (candidate !== "ffmpeg" && !(await fileExistsOnDisk(candidate))) {
        continue;
      }
      const probe = await probeFfmpegVersion(candidate);
      if (probe.ok) {
        detectedBinary = candidate;
        version = probe.version;
        break;
      }
      lastError = probe.error;
    }
  }

  if (!detectedBinary) {
    const detail = lastError ? ` (${lastError})` : "";
    return {
      ok: false,
      availableEncoders: [],
      error: `FFmpeg not found${detail}. Install FFmpeg or set a custom path in settings.`,
    };
  }

  const availableEncoders: string[] = [];
  try {
    const encRes = await runProcess(detectedBinary, [
      "-hide_banner",
      "-encoders",
    ]);
    for (const enc of DETECTABLE_ENCODERS) {
      if (encRes.stdout.includes(enc)) {
        availableEncoders.push(enc);
      }
    }
  } catch {
    // Encoder listing is optional; version check already succeeded
  }

  let vaapiStatus: string | undefined;
  if (availableEncoders.includes("h264_vaapi")) {
    const device = await resolveVaapiDevice(vaapiDevice);
    vaapiStatus = device
      ? `VAAPI: ${device}`
      : "VAAPI: no render device found";
  }

  return {
    ok: true,
    detectedPath: detectedBinary,
    version: version ?? "FFmpeg detected",
    availableEncoders,
    vaapiStatus,
  };
}

export function getVideoEncodersToTry(
  videoEncoder: VideoEncoder
): Exclude<VideoEncoder, "auto">[] {
  if (videoEncoder === "auto") {
    return ["h264_nvenc", "h264_videotoolbox", "h264_vaapi", "libx264"];
  }
  return [videoEncoder];
}

export async function resolveVaapiDevice(
  customDevice?: string
): Promise<string | null> {
  const trimmed = customDevice?.trim() ?? "";
  if (trimmed.length > 0) {
    return (await fileExistsOnDisk(trimmed)) ? trimmed : null;
  }

  try {
    const entries = await nodeFs.readdir("/dev/dri");
    const renderNodes = entries
      .filter((name) => name.startsWith("renderD"))
      .sort();

    for (const node of renderNodes) {
      const candidate = `/dev/dri/${node}`;
      if (await fileExistsOnDisk(candidate)) {
        return candidate;
      }
    }
  } catch {
    // /dev/dri not available on this platform or permission denied
  }

  return null;
}

export function mapWebmVp9Crf(videoQuality: number): number {
  const q = Math.min(40, Math.max(18, Math.round(videoQuality)));
  return Math.min(45, Math.max(20, Math.round(q + 4)));
}

export function buildWebmVideoArgs(
  inputDiskPath: string,
  outputPath: string,
  codec: "libvpx-vp9" | "libvpx",
  settings: StonePressSettings
): string[] {
  const vp9Crf = mapWebmVp9Crf(settings.videoQuality);
  const videoArgs =
    codec === "libvpx-vp9"
      ? [
          "-c:v",
          "libvpx-vp9",
          "-b:v",
          "0",
          "-crf",
          String(vp9Crf),
          "-deadline",
          "good",
          "-cpu-used",
          "2",
          "-row-mt",
          "1",
        ]
      : ["-c:v", "libvpx", "-b:v", "0", "-crf", String(vp9Crf)];

  return [
    "-y",
    "-loglevel",
    "error",
    "-i",
    inputDiskPath,
    ...videoArgs,
    "-c:a",
    "libopus",
    "-b:a",
    `${settings.videoAudioBitrate}k`,
    outputPath,
  ];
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
      return ["-vf", "format=nv12,hwupload", "-c:v", "h264_vaapi", "-rc_mode", "CQP", "-qp", String(q)];
    case "libx264":
    default:
      return ["-c:v", "libx264", "-crf", String(q), "-preset", "medium", "-pix_fmt", "yuv420p"];
  }
}

export function buildVideoFfmpegArgs(
  inputDiskPath: string,
  outputPath: string,
  targetExtension: string,
  encoder: Exclude<VideoEncoder, "auto">,
  settings: StonePressSettings,
  vaapiDevice?: string | null
): string[] {
  const preInputArgs: string[] = [];
  if (encoder === "h264_vaapi") {
    if (!vaapiDevice) {
      throw new Error(
        "No readable VAAPI render device found under /dev/dri/renderD*. Set a custom VAAPI device in settings or switch Video encoder to Auto or CPU (libx264)."
      );
    }
    preInputArgs.push("-vaapi_device", vaapiDevice);
  }

  const ext = targetExtension.toLowerCase();
  const faststartArgs =
    ext === "mp4" || ext === "mov" ? ["-movflags", "+faststart"] : [];

  return [
    "-y",
    "-loglevel",
    "error",
    ...preInputArgs,
    "-i",
    inputDiskPath,
    ...buildVideoEncoderArgs(encoder, settings.videoQuality),
    ...faststartArgs,
    "-c:a",
    "aac",
    "-b:a",
    `${settings.videoAudioBitrate}k`,
    outputPath,
  ];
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
  const binary =
    (await detectFfmpegBinary(settings.ffmpegPath)) ??
    resolveFfmpegBinary(settings.ffmpegPath);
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
      if (targetExtension === "webm") {
        const webmCodecs: Array<"libvpx-vp9" | "libvpx"> = [
          "libvpx-vp9",
          "libvpx",
        ];
        let lastError = "WebM video compression failed.";

        for (const codec of webmCodecs) {
          const args = buildWebmVideoArgs(
            inputDiskPath,
            outputPath,
            codec,
            settings
          );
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

      const encodersToTry = getVideoEncodersToTry(settings.videoEncoder);
      let lastError = "Video compression failed.";

      for (const encoder of encodersToTry) {
        let vaapiDevice: string | null = null;
        if (encoder === "h264_vaapi") {
          vaapiDevice = await resolveVaapiDevice(settings.vaapiDevice);
          if (!vaapiDevice) {
            const customDev = settings.vaapiDevice.trim();
            const deviceErr = customDev
              ? `Configured VAAPI render device "${customDev}" was not found or is not accessible. Update VAAPI render device or switch Video encoder to Auto or CPU (libx264).`
              : "No readable VAAPI render device found under /dev/dri/renderD*. Set a custom VAAPI device in settings or switch Video encoder to Auto or CPU (libx264).";
            if (settings.videoEncoder === "h264_vaapi") {
              throw new Error(
                `Video encoder "h264_vaapi" failed: ${deviceErr}`
              );
            }
            lastError = deviceErr;
            continue;
          }
        }

        const args = buildVideoFfmpegArgs(
          inputDiskPath,
          outputPath,
          targetExtension,
          encoder,
          settings,
          vaapiDevice
        );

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

      if (settings.videoEncoder !== "auto") {
        throw new Error(
          `Video encoder "${settings.videoEncoder}" failed: ${lastError}. Switch Video encoder to Auto or CPU (libx264) in settings.`
        );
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
