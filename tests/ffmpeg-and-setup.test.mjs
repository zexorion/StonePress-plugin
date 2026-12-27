import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const bundle = require("../.test-dist/bundle.cjs");
const {
  obsidian,
  DEFAULT_SETTINGS,
  buildCompressionPreset,
  buildVideoFfmpegArgs,
  buildWebmVideoArgs,
  compressWithFfmpeg,
  detectFfmpegBinary,
  getCandidateFfmpegPaths,
  getVideoEncodersToTry,
  mapWebmVp9Crf,
  resolveVaapiDevice,
  testFfmpeg,
  FfmpegSetupModal,
  detectInstallGuide,
  CompressionManager,
  StonePressPlugin,
} = bundle;

globalThis.activeDocument = { activeElement: null };
globalThis.window = globalThis;

function hasFfmpegAvailable() {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

const HAS_FFMPEG = hasFfmpegAvailable();
const tmpDirs = [];

after(async () => {
  for (const dir of tmpDirs) {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

describe("WebM video compression & VAAPI hardware encoding", () => {
  test("WebM arg builder uses VP9 + Opus without movflags and maps quality cleanly", () => {
    assert.strictEqual(mapWebmVp9Crf(28), 32);
    assert.strictEqual(mapWebmVp9Crf(18), 22);
    assert.strictEqual(mapWebmVp9Crf(40), 44);

    const vp9Args = buildWebmVideoArgs(
      "/tmp/in.webm",
      "/tmp/out.webm",
      "libvpx-vp9",
      { ...DEFAULT_SETTINGS, videoQuality: 28, videoAudioBitrate: 96 }
    );
    assert(vp9Args.includes("libvpx-vp9"));
    assert(vp9Args.includes("-deadline"));
    assert(vp9Args.includes("good"));
    assert(vp9Args.includes("-cpu-used"));
    assert(vp9Args.includes("2"));
    assert(vp9Args.includes("-row-mt"));
    assert(vp9Args.includes("libopus"));
    assert(vp9Args.includes("96k"));
    assert(!vp9Args.includes("-movflags"), "WebM must NOT pass -movflags");

    assert.strictEqual(
      buildCompressionPreset("video", "webm", {
        ...DEFAULT_SETTINGS,
        videoQuality: 28,
        videoAudioBitrate: 128,
      }),
      "vid:webm:vp9:crf32:opus128k"
    );
    assert.strictEqual(
      buildCompressionPreset("video", "mp4", {
        ...DEFAULT_SETTINGS,
        videoQuality: 28,
        videoAudioBitrate: 128,
      }),
      "vid:crf28:a128k"
    );

    const vp8Args = buildWebmVideoArgs(
      "/tmp/in.webm",
      "/tmp/out.webm",
      "libvpx",
      DEFAULT_SETTINGS
    );
    assert(vp8Args.includes("libvpx"));
    assert(!vp8Args.includes("-row-mt"));
    assert(vp8Args.includes("libopus"));
    assert(!vp8Args.includes("-movflags"));
  });

  test("real .webm video compresses to valid VP9 + Opus container", { skip: !HAS_FFMPEG }, async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-webm-"));
    tmpDirs.push(tmpDir);
    const inputPath = path.join(tmpDir, "clip.webm");

    execFileSync(
      "ffmpeg",
      [
        "-y", "-loglevel", "error",
        "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=15:duration=2",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
        "-c:v", "libvpx", "-b:v", "1500k",
        "-c:a", "libopus", "-b:a", "192k",
        inputPath,
      ],
      { stdio: "pipe" }
    );
    const origSize = fs.statSync(inputPath).size;

    const out = await compressWithFfmpeg(
      inputPath,
      "webm",
      "video",
      { ...DEFAULT_SETTINGS, videoQuality: 34, videoAudioBitrate: 64 }
    );
    try {
      assert.strictEqual(out.targetExtension, "webm");
      assert(out.sizeBytes > 0 && out.sizeBytes < origSize, `Expected smaller WebM (${out.sizeBytes} < ${origSize})`);

      const probeRaw = execFileSync(
        "ffprobe",
        [
          "-v", "error",
          "-show_entries", "stream=codec_type,codec_name",
          "-of", "json",
          out.outputPath,
        ],
        { encoding: "utf8" }
      );
      const streams = JSON.parse(probeRaw).streams;
      const codecs = streams.map((s) => s.codec_name);
      assert(codecs.includes("vp9") || codecs.includes("vp8"), `Expected vp9/vp8 codec, got ${codecs.join(",")}`);
      assert(codecs.includes("opus"), `Expected opus audio codec, got ${codecs.join(",")}`);
    } finally {
      await out.cleanup();
    }
  });

  test("VAAPI arg builder places -vaapi_device before -i and uses format=nv12,hwupload + CQP", () => {
    const args = buildVideoFfmpegArgs(
      "/tmp/in.mp4",
      "/tmp/out.mp4",
      "mp4",
      "h264_vaapi",
      { ...DEFAULT_SETTINGS, videoQuality: 26, videoAudioBitrate: 128 },
      "/dev/dri/renderD128"
    );

    const vaapiIdx = args.indexOf("-vaapi_device");
    const inputIdx = args.indexOf("-i");
    assert(vaapiIdx >= 0 && inputIdx > vaapiIdx, "-vaapi_device MUST come before -i");
    assert.strictEqual(args[vaapiIdx + 1], "/dev/dri/renderD128");
    assert(args.includes("format=nv12,hwupload"));
    assert(args.includes("h264_vaapi"));
    assert(args.includes("-rc_mode"));
    assert(args.includes("CQP"));
    assert(args.includes("-movflags"));

    // MKV should NOT include -movflags +faststart
    const mkvArgs = buildVideoFfmpegArgs(
      "/tmp/in.mkv",
      "/tmp/out.mkv",
      "mkv",
      "libx264",
      DEFAULT_SETTINGS
    );
    assert(!mkvArgs.includes("-movflags"), "MKV must not pass -movflags");

    // Missing VAAPI device throws actionable error
    assert.throws(
      () =>
        buildVideoFfmpegArgs(
          "/tmp/in.mp4",
          "/tmp/out.mp4",
          "mp4",
          "h264_vaapi",
          DEFAULT_SETTINGS,
          null
        ),
      /VAAPI render device/
    );
  });

  test("resolveVaapiDevice validates custom device existence and testFfmpeg reports missing custom device", async () => {
    const missing = await resolveVaapiDevice("/dev/dri/nonexistent_renderD999");
    assert.strictEqual(missing, null, "Nonexistent custom VAAPI device must return null");

    if (HAS_FFMPEG) {
      const res = await testFfmpeg("", "/dev/dri/nonexistent_renderD999");
      assert.strictEqual(res.ok, true);
      if (res.availableEncoders.includes("h264_vaapi")) {
        assert.strictEqual(
          res.vaapiStatus,
          "VAAPI: no render device found",
          "testFfmpeg must not claim a nonexistent custom VAAPI path is available"
        );
      }
    }
  });

  test("explicit hardware encoder never silently falls back to libx264", async () => {
    assert.deepStrictEqual(getVideoEncodersToTry("auto"), [
      "h264_nvenc",
      "h264_videotoolbox",
      "h264_vaapi",
      "libx264",
    ]);
    assert.deepStrictEqual(getVideoEncodersToTry("h264_vaapi"), ["h264_vaapi"]);
    assert.deepStrictEqual(getVideoEncodersToTry("h264_nvenc"), ["h264_nvenc"]);
    assert.deepStrictEqual(getVideoEncodersToTry("h264_videotoolbox"), [
      "h264_videotoolbox",
    ]);

    if (HAS_FFMPEG) {
      const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-vaapi-"));
      tmpDirs.push(tmpDir);
      const mp4 = path.join(tmpDir, "tiny.mp4");
      execFileSync(
        "ffmpeg",
        [
          "-y", "-loglevel", "error",
          "-f", "lavfi", "-i", "testsrc2=size=160x120:rate=10:duration=1",
          "-c:v", "libx264", "-pix_fmt", "yuv420p",
          mp4,
        ],
        { stdio: "pipe" }
      );

      await assert.rejects(
        () =>
          compressWithFfmpeg(mp4, "mp4", "video", {
            ...DEFAULT_SETTINGS,
            videoEncoder: "h264_vaapi",
            vaapiDevice: "/dev/dri/nonexistent_renderD999",
          }),
        /Video encoder "h264_vaapi" failed/
      );
    }
  });
});

describe("OS-specific FFmpeg setup modal & smart detection", () => {
  test("detectInstallGuide returns only matching OS/distro command", () => {
    const win = detectInstallGuide("win32");
    assert.strictEqual(win.command, "winget install Gyan.FFmpeg");
    assert(!win.command.includes("brew") && !win.command.includes("pacman"));

    const mac = detectInstallGuide("darwin");
    assert.strictEqual(mac.command, "brew install ffmpeg");
    assert(!mac.command.includes("winget") && !mac.command.includes("apt"));

    assert.strictEqual(detectInstallGuide("linux", "ID=arch").command, "sudo pacman -S ffmpeg");
    assert.strictEqual(detectInstallGuide("linux", "ID=manjaro\nID_LIKE=arch").command, "sudo pacman -S ffmpeg");
    assert.strictEqual(detectInstallGuide("linux", "ID=ubuntu\nID_LIKE=debian").command, "sudo apt install ffmpeg");
    assert.strictEqual(detectInstallGuide("linux", "ID=fedora").command, "sudo dnf install ffmpeg");
    assert.strictEqual(detectInstallGuide("linux", 'ID="opensuse-tumbleweed"').command, "sudo zypper install ffmpeg");

    const fallback = detectInstallGuide("linux", "ID=alpine");
    assert(fallback.command.includes("apt") && fallback.command.includes("pacman") && fallback.command.includes("dnf"));

    const winPaths = getCandidateFfmpegPaths("win32", { LOCALAPPDATA: "C:\\Local", USERPROFILE: "C:\\User" }, "C:\\User");
    assert(winPaths.includes("C:\\ffmpeg\\bin\\ffmpeg.exe"));
    assert(winPaths.some((p) => p.includes("WinGet\\Links\\ffmpeg.exe")));
    const macPaths = getCandidateFfmpegPaths("darwin", {}, "/Users/u");
    assert(macPaths.includes("/opt/homebrew/bin/ffmpeg"));
    const linPaths = getCandidateFfmpegPaths("linux", {}, "/home/u");
    assert(linPaths.includes("/usr/bin/ffmpeg") && linPaths.includes("/home/u/.local/bin/ffmpeg"));
  });

  test("testFfmpeg, FfmpegSetupModal Copy/Re-check, and pre-flight check work cleanly", { skip: !HAS_FFMPEG }, async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-setup-"));
    tmpDirs.push(tmpDir);
    const app = obsidian.createMockApp(tmpDir);

    const okRes = await testFfmpeg("");
    assert.strictEqual(okRes.ok, true);
    assert(okRes.detectedPath && okRes.version);
    assert(
      okRes.availableEncoders.includes("libvpx-vp9") ||
        okRes.availableEncoders.includes("libopus") ||
        okRes.availableEncoders.includes("libx264")
    );
    if (okRes.availableEncoders.includes("h264_vaapi")) {
      assert(okRes.vaapiStatus && okRes.vaapiStatus.startsWith("VAAPI:"));
    }

    const badRes = await testFfmpeg("/nonexistent/stonepress-missing-ffmpeg");
    assert.strictEqual(badRes.ok, false);
    assert.strictEqual(await detectFfmpegBinary("/nonexistent/stonepress-missing-ffmpeg"), null);

    // FfmpegSetupModal DOM + Copy + Re-check
    let copied = "";
    const origNav = globalThis.navigator;
    Object.defineProperty(globalThis, "navigator", {
      value: { clipboard: { async writeText(t) { copied = t; } } },
      configurable: true,
    });
    try {
      let currentPath = "/nonexistent/stonepress-missing-ffmpeg";
      let resolved = 0;
      const modal = new FfmpegSetupModal(
        app,
        () => currentPath,
        () => { resolved++; },
        detectInstallGuide("linux", "ID=arch")
      );
      modal.open();

      const codeEl = modal.contentEl.findOne((e) => e.tagName === "CODE");
      assert.strictEqual(codeEl.textContent, "sudo pacman -S ffmpeg");

      const copyBtn = modal.contentEl.findOne((e) => e.tagName === "BUTTON" && e.textContent === "Copy");
      copyBtn.click();
      await new Promise((r) => setTimeout(r, 10));
      assert.strictEqual(copied, "sudo pacman -S ffmpeg");

      const recheckBtn = modal.contentEl.findOne((e) => e.tagName === "BUTTON" && e.textContent === "Re-check FFmpeg");
      const statusEl = modal.contentEl.findOne((e) => e.hasClass("stonepress-setup-status"));
      recheckBtn.click();
      await new Promise((r) => setTimeout(r, 40));
      assert.strictEqual(modal.isOpen, true);
      assert(!statusEl.hasClass("is-hidden"));

      currentPath = okRes.detectedPath;
      recheckBtn.click();
      for (let i = 0; i < 40 && modal.isOpen; i++) {
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.strictEqual(modal.isOpen, false);
      assert.strictEqual(resolved, 1);
    } finally {
      Object.defineProperty(globalThis, "navigator", { value: origNav, configurable: true });
    }

    // Pre-flight check in StonePressPlugin: blocks audio/video/ffmpeg-img, never blocks canvas-img
    const plugin = new StonePressPlugin(app, { id: "stonepress" });
    plugin._data = {
      ...DEFAULT_SETTINGS,
      ffmpegPath: "/nonexistent/stonepress-missing-ffmpeg",
      imageEngine: "canvas",
    };
    await plugin.onload();

    const opened = [];
    obsidian.Modal._onOpenHook = (m) => opened.push(m);
    const origStartQueue = CompressionManager.prototype.startQueue;
    let queueStarts = 0;
    CompressionManager.prototype.startQueue = () => {
      queueStarts++;
      return {
        enqueue: () => 0,
        cancel: () => {},
        getProgress: () => ({ current: 1, total: 1, currentFile: "a.jpg", compressed: 1, skipped: 0, failed: 0 }),
        isCancelling: () => false,
        promise: Promise.resolve({ compressed: 1, skipped: 0, failed: 0, cancelled: false, totalOriginalBytes: 100, totalNewBytes: 50, backupFolders: [], errors: [] }),
      };
    };

    try {
      const mkItem = (p, type) => ({
        file: new obsidian.TFile(app.vault, p, { ctime: 1, mtime: 1, size: 100 }),
        type,
        size: 100,
      });

      await plugin.runCompressionBatch([mkItem("a.m4a", "audio")]);
      assert.strictEqual(queueStarts, 0);
      assert(opened[0] instanceof FfmpegSetupModal);
      opened[0].close();

      opened.length = 0;
      await plugin.runCompressionBatch([mkItem("a.jpg", "image")]);
      assert.strictEqual(queueStarts, 1, "Canvas image must not block on missing FFmpeg");
      assert(!opened.some((m) => m instanceof FfmpegSetupModal));
    } finally {
      CompressionManager.prototype.startQueue = origStartQueue;
      obsidian.Modal._onOpenHook = null;
    }
  });
});
