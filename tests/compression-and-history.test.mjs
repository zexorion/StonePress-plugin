import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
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
  isAnimatedWebp,
  isApng,
  atomicReplaceDiskFile,
  atomicWriteBufferToDisk,
  BackupManager,
  HistoryManager,
  CompressionManager,
  StonePressPlugin,
} = bundle;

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

function sha256Short(filePath) {
  return crypto
    .createHash("sha256")
    .update(fs.readFileSync(filePath))
    .digest("hex")
    .slice(0, 16);
}

function makeWebpHeader({ vp8xFlags = null, hasAnimChunk = false }) {
  const chunks = [];
  if (vp8xFlags !== null) {
    const payload = Buffer.alloc(10, 0);
    payload[0] = vp8xFlags;
    const hdr = Buffer.alloc(8);
    hdr.write("VP8X", 0, "ascii");
    hdr.writeUInt32LE(10, 4);
    chunks.push(hdr, payload);
  } else {
    const payload = Buffer.from([1, 2, 3, 4]);
    const hdr = Buffer.alloc(8);
    hdr.write("VP8 ", 0, "ascii");
    hdr.writeUInt32LE(4, 4);
    chunks.push(hdr, payload);
  }
  if (hasAnimChunk) {
    const payload = Buffer.alloc(6, 0);
    const hdr = Buffer.alloc(8);
    hdr.write("ANIM", 0, "ascii");
    hdr.writeUInt32LE(6, 4);
    chunks.push(hdr, payload);
  }
  const body = Buffer.concat(chunks);
  const riff = Buffer.alloc(12);
  riff.write("RIFF", 0, "ascii");
  riff.writeUInt32LE(body.length + 4, 4);
  riff.write("WEBP", 8, "ascii");
  return Buffer.concat([riff, body]);
}

function makePngChunk(type, dataLen) {
  const buf = Buffer.alloc(12 + dataLen, 0);
  buf.writeUInt32BE(dataLen, 0);
  buf.write(type, 4, "ascii");
  return buf;
}

function makePng(chunkTypes) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([sig, ...chunkTypes.map((t) => makePngChunk(t, 4))]);
}

describe("Animated image guard (WebP & APNG)", () => {
  test("isAnimatedWebp detects VP8X animation flag and ANIM chunk accurately", () => {
    assert.strictEqual(isAnimatedWebp(makeWebpHeader({ vp8xFlags: 0x02 })), true);
    assert.strictEqual(isAnimatedWebp(makeWebpHeader({ vp8xFlags: 0x12 })), true);
    assert.strictEqual(isAnimatedWebp(makeWebpHeader({ vp8xFlags: 0x00, hasAnimChunk: true })), true);
    assert.strictEqual(isAnimatedWebp(makeWebpHeader({ vp8xFlags: 0x10 })), false);
    assert.strictEqual(isAnimatedWebp(makeWebpHeader({ vp8xFlags: null })), false);
    assert.strictEqual(isAnimatedWebp(Buffer.from("NOT_A_WEBP_FILE")), false);
  });

  test("isApng detects acTL chunk before IDAT accurately", () => {
    assert.strictEqual(isApng(makePng(["IHDR", "acTL", "IDAT", "IEND"])), true);
    assert.strictEqual(isApng(makePng(["IHDR", "IDAT", "IEND"])), false);
    assert.strictEqual(isApng(makePng(["IHDR", "IDAT", "acTL", "IEND"])), false);
    assert.strictEqual(isApng(Buffer.from("NOT_A_PNG_FILE")), false);
  });

  test("both Canvas and FFmpeg image engines skip animated WebP & APNG without recording history", async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-anim-"));
    tmpDirs.push(tmpDir);

    await fsp.writeFile(path.join(tmpDir, "anim.webp"), makeWebpHeader({ vp8xFlags: 0x02 }));
    await fsp.writeFile(path.join(tmpDir, "anim.png"), makePng(["IHDR", "acTL", "IDAT", "IEND"]));

    const app = obsidian.createMockApp(tmpDir);
    app.vault._refreshFilesFromDisk();

    for (const engine of ["canvas", "ffmpeg"]) {
      const settings = {
        ...DEFAULT_SETTINGS,
        imageEngine: engine,
        convertImagesToWebp: false,
      };
      const history = new HistoryManager(app, settings, "stonepress");
      await history.load();
      const cm = new CompressionManager(app, settings, history);

      const webpRes = await cm.compressItem({
        file: app.vault.getAbstractFileByPath("anim.webp"),
        type: "image",
        size: 30,
      });
      assert.strictEqual(webpRes.status, "skipped", `${engine}: animated WebP must be skipped`);
      assert.strictEqual(webpRes.reason, "Animated image skipped to preserve animation");
      assert.strictEqual(history.getEntry("anim.webp"), undefined);

      const pngRes = await cm.compressItem({
        file: app.vault.getAbstractFileByPath("anim.png"),
        type: "image",
        size: 60,
      });
      assert.strictEqual(pngRes.status, "skipped", `${engine}: APNG must be skipped (not failed)`);
      assert.strictEqual(pngRes.reason, "Animated image skipped to preserve animation");
      assert.strictEqual(history.getEntry("anim.png"), undefined);
    }
  });
});

describe("Atomic replacement, rollback, & safe history recording", () => {
  test("atomicReplaceDiskFile and atomicWriteBufferToDisk replace cleanly with no stray temp files", async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-atomic-"));
    tmpDirs.push(tmpDir);

    const src = path.join(tmpDir, "new.bin");
    const dst = path.join(tmpDir, "target.bin");
    await fsp.writeFile(src, Buffer.from("NEW_CONTENT_123"));
    await fsp.writeFile(dst, Buffer.from("OLD_CONTENT"));

    await atomicReplaceDiskFile(src, dst);
    assert.strictEqual(fs.readFileSync(dst, "utf8"), "NEW_CONTENT_123");

    const buf = new Uint8Array(Buffer.from("ATOMIC_BUFFER_DATA")).buffer;
    await atomicWriteBufferToDisk(buf, dst);
    assert.strictEqual(fs.readFileSync(dst, "utf8"), "ATOMIC_BUFFER_DATA");

    const leftovers = fs.readdirSync(tmpDir).filter((f) => f.includes(".stonepress-tmp-"));
    assert.strictEqual(leftovers.length, 0);
  });

  test("HistoryManager.lookup does not write disk per call and record() preserves old entry on hash error", async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-hist-"));
    tmpDirs.push(tmpDir);

    await fsp.writeFile(path.join(tmpDir, "a.m4a"), Buffer.from("COMPRESSED_AUDIO_DATA"));
    const app = obsidian.createMockApp(tmpDir);
    app.vault._refreshFilesFromDisk();

    const history = new HistoryManager(app, DEFAULT_SETTINGS, "stonepress");
    await history.load();
    const f = app.vault.getAbstractFileByPath("a.m4a");
    await history.record(f, 500, "m4a:64k:mono");
    await history.save();

    // Rename file on disk and verify lookup marks dirty WITHOUT calling adapter.write
    await app.fileManager.renameFile(f, "b.m4a");
    let writeCalls = 0;
    const origWrite = app.vault.adapter.write.bind(app.vault.adapter);
    app.vault.adapter.write = async (...args) => {
      writeCalls++;
      return await origWrite(...args);
    };

    const lookupRes = await history.lookup(f);
    assert.strictEqual(lookupRes.alreadyCompressed, true);
    assert.strictEqual(writeCalls, 0, "lookup() must NOT write compressed-index.json per call");

    await history.saveIfDirty();
    assert.strictEqual(writeCalls, 1, "saveIfDirty() writes once after batch/scan");

    // Verify record() does NOT delete previousPath if computeFileHash throws
    const origHash = history.computeFileHash.bind(history);
    history.computeFileHash = async () => {
      throw new Error("Simulated hash failure");
    };
    await assert.rejects(() => history.record(f, 500, "m4a:32k:mono", "b.m4a"), /Simulated hash failure/);
    assert(history.getEntry("b.m4a"), "Old history entry must remain intact if record() throws");
    history.computeFileHash = origHash;
  });

  test("non-fatal historyManager.record failure does not mark compressed file as failed; renameFile failure rolls back", { skip: !HAS_FFMPEG }, async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-safe-"));
    tmpDirs.push(tmpDir);

    const wavPath = path.join(tmpDir, "clip.wav");
    const m4aPath = path.join(tmpDir, "voice.m4a");
    execFileSync(
      "ffmpeg",
      ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-ac", "2", "-c:a", "pcm_s16le", wavPath],
      { stdio: "pipe" }
    );
    execFileSync(
      "ffmpeg",
      ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "anoisesrc=color=pink:duration=3:amplitude=0.4", "-ac", "2", "-c:a", "aac", "-b:a", "256k", m4aPath],
      { stdio: "pipe" }
    );
    const origWavHash = sha256Short(wavPath);

    const app = obsidian.createMockApp(tmpDir);
    app.vault._refreshFilesFromDisk();
    const history = new HistoryManager(app, DEFAULT_SETTINGS, "stonepress");
    await history.load();

    // 1. Force history.record to throw -> compressItem must still return status: "compressed"
    const origRecord = history.record.bind(history);
    history.record = async () => {
      throw new Error("Disk full during history write");
    };
    const cm = new CompressionManager(app, DEFAULT_SETTINGS, history);
    const m4aFile = app.vault.getAbstractFileByPath("voice.m4a");
    const res = await cm.compressItem({ file: m4aFile, type: "audio", size: m4aFile.stat.size });
    assert.strictEqual(res.status, "compressed", "History write failure must NOT fail a completed compression");
    history.record = origRecord;

    // 2. Force fileManager.renameFile to throw during wav->mp3 -> bytes must roll back to original WAV (with backup enabled AND disabled)
    const origRename = app.fileManager.renameFile.bind(app.fileManager);
    app.fileManager.renameFile = async () => {
      throw new Error("Simulated rename failure");
    };
    const wavFile = app.vault.getAbstractFileByPath("clip.wav");
    const wavRes = await cm.compressItem({ file: wavFile, type: "audio", size: wavFile.stat.size });
    assert.strictEqual(wavRes.status, "failed");
    assert.strictEqual(sha256Short(wavPath), origWavHash, "Original WAV bytes must be rolled back on rename failure");

    // 3. Same rollback test with enableBackup: false
    const noBackupCm = new CompressionManager(
      app,
      { ...DEFAULT_SETTINGS, enableBackup: false },
      history
    );
    const noBackupRes = await noBackupCm.compressItem({
      file: wavFile,
      type: "audio",
      size: wavFile.stat.size,
    });
    assert.strictEqual(noBackupRes.status, "failed");
    assert.strictEqual(
      sha256Short(wavPath),
      origWavHash,
      "Original WAV bytes must still be rolled back when enableBackup is false"
    );
    app.fileManager.renameFile = origRename;
  });

  test("end-to-end history, re-compress backup preservation, and sequential background queue", { skip: !HAS_FFMPEG }, async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-e2e-"));
    tmpDirs.push(tmpDir);

    await fsp.mkdir(path.join(tmpDir, "media"), { recursive: true });
    for (const name of ["a1.m4a", "a2.m4a", "a3.m4a"]) {
      execFileSync(
        "ffmpeg",
        ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "anoisesrc=color=pink:duration=3:amplitude=0.4", "-ac", "2", "-c:a", "aac", "-b:a", "256k", path.join(tmpDir, "media", name)],
        { stdio: "pipe" }
      );
    }

    const app = obsidian.createMockApp(tmpDir);
    app.vault._refreshFilesFromDisk();
    const plugin = new StonePressPlugin(app, { id: "stonepress" });
    plugin._data = { ...DEFAULT_SETTINGS };
    await plugin.onload();

    const f1 = app.vault.getAbstractFileByPath("media/a1.m4a");
    const f2 = app.vault.getAbstractFileByPath("media/a2.m4a");
    const f3 = app.vault.getAbstractFileByPath("media/a3.m4a");
    const origF1Hash = sha256Short(app.vault.adapter.getFullPath(f1.path));

    // Start queue with f1, append f2 + dup f1 + f3 mid-run
    const origCompress = CompressionManager.prototype.compressItem;
    let inFlight = 0;
    let maxConcurrent = 0;
    let startedResolve;
    const started = new Promise((r) => { startedResolve = r; });

    CompressionManager.prototype.compressItem = async function (item, signal) {
      inFlight++;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      if (startedResolve) { startedResolve(); startedResolve = null; }
      try {
        return await origCompress.call(this, item, signal);
      } finally {
        inFlight--;
      }
    };

    try {
      const p = plugin.runCompressionBatch([{ file: f1, type: "audio", size: f1.stat.size }]);
      await started;
      await plugin.runCompressionBatch([
        { file: f1, type: "audio", size: f1.stat.size },
        { file: f2, type: "audio", size: f2.stat.size },
        { file: f3, type: "audio", size: f3.stat.size },
      ]);
      await p;
    } finally {
      CompressionManager.prototype.compressItem = origCompress;
    }

    assert.strictEqual(maxConcurrent, 1, "Queue must run strictly sequentially");

    // Reload history from disk
    const reloaded = new HistoryManager(app, DEFAULT_SETTINGS, "stonepress");
    await reloaded.load();
    assert.strictEqual(reloaded.getStats().count, 3);

    // Re-compress f1 at 32k -> count increments to 2 & backup keeps true original
    const bm = new BackupManager(app, DEFAULT_SETTINGS);
    const recompCm = new CompressionManager(app, { ...DEFAULT_SETTINGS, audioBitrateM4a: 32 }, reloaded);
    app.vault._syncFileStat(f1);
    const rr = await recompCm.compressBatch([{ file: f1, type: "audio", size: f1.stat.size, forceRecompress: true }]);
    assert.strictEqual(rr.compressed, 1);
    assert.strictEqual(reloaded.getEntry("media/a1.m4a").count, 2);
    const bkp = await bm.findBackupForFile(f1);
    assert.strictEqual(sha256Short(app.vault.adapter.getFullPath(bkp.backupPath)), origF1Hash);
  });

  test("BatchSummary tracks skipReasons & skippedPngNotSmaller and showSummaryNotice shows reason + PNG->WebP tip", async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-skip-tip-"));
    tmpDirs.push(tmpDir);

    await fsp.writeFile(path.join(tmpDir, "shot.png"), Buffer.from("PNG_DATA"));
    await fsp.writeFile(path.join(tmpDir, "anim.png"), makePng(["IHDR", "acTL", "IDAT", "IEND"]));

    const app = obsidian.createMockApp(tmpDir);
    app.vault._refreshFilesFromDisk();
    const plugin = new StonePressPlugin(app, { id: "stonepress" });
    plugin._data = { ...DEFAULT_SETTINGS, imageEngine: "canvas", convertImagesToWebp: false };
    await plugin.onload();

    const origCompress = CompressionManager.prototype.compressItem;
    CompressionManager.prototype.compressItem = async function (item) {
      if (item.file.name === "shot.png") {
        return {
          file: item.file,
          status: "skipped",
          originalBytes: 1000,
          newBytes: 1000,
          reason: "Compressed file is not smaller",
        };
      }
      return {
        file: item.file,
        status: "skipped",
        originalBytes: 1000,
        newBytes: 1000,
        reason: "Animated image skipped to preserve animation",
      };
    };

    try {
      const fShot = app.vault.getAbstractFileByPath("shot.png");
      const fAnim = app.vault.getAbstractFileByPath("anim.png");
      const cm = new CompressionManager(app, plugin.settings, plugin.historyManager);

      // Single PNG skipped -> skipReasons: { "not smaller": 1 }, skippedPngNotSmaller: 1
      const sum1 = await cm.compressBatch([{ file: fShot, type: "image", size: 1000 }]);
      assert.deepStrictEqual(sum1.skipReasons, { "not smaller": 1 });
      assert.strictEqual(sum1.skippedPngNotSmaller, 1);

      obsidian.Notice.history.length = 0;
      plugin.showSummaryNotice(sum1);
      assert.strictEqual(obsidian.Notice.history.length, 1);
      assert(obsidian.Notice.history[0].includes("Skipped: 1 (not smaller)"));
      assert(obsidian.Notice.history[0].includes('Tip: Enable "Convert JPG and PNG to WebP".'));

      // Multiple skip reasons -> "Skipped: 2 (1 not smaller, 1 animated)"
      const sum2 = await cm.compressBatch([
        { file: fShot, type: "image", size: 1000 },
        { file: fAnim, type: "image", size: 1000 },
      ]);
      assert.deepStrictEqual(sum2.skipReasons, { "not smaller": 1, animated: 1 });
      assert.strictEqual(sum2.skippedPngNotSmaller, 1);

      obsidian.Notice.history.length = 0;
      plugin.showSummaryNotice(sum2);
      assert(obsidian.Notice.history[0].includes("Skipped: 2 (1 not smaller, 1 animated)"));

      // When convertImagesToWebp is true, omit the tip
      plugin.settings.convertImagesToWebp = true;
      obsidian.Notice.history.length = 0;
      plugin.showSummaryNotice(sum1);
      assert(!obsidian.Notice.history[0].includes('Convert JPG and PNG to WebP'));
    } finally {
      CompressionManager.prototype.compressItem = origCompress;
      plugin.onunload();
    }
  });
});
