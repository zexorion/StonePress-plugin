import assert from "node:assert/strict";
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
  CompressionManager,
  ProgressModal,
  StonePressPlugin,
} = bundle;

globalThis.activeDocument = { activeElement: null };
globalThis.window = globalThis;

const tmpDirs = [];

after(async () => {
  for (const dir of tmpDirs) {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

async function createTempFile(app, root, relPath, content = "MEDIA_BYTES_1234567890") {
  const full = path.join(root, relPath);
  await fsp.mkdir(path.dirname(full), { recursive: true });
  await fsp.writeFile(full, Buffer.from(content));
  const st = await fsp.stat(full);
  const tf = new obsidian.TFile(app.vault, relPath, {
    ctime: Math.round(st.ctimeMs),
    mtime: Math.round(st.mtimeMs),
    size: st.size,
  });
  app.vault._registerFile(tf);
  return tf;
}

describe("Auto-compress on paste/drop (v1.3.0)", () => {
  test("disabled by default (autoCompressOnAdd: false) does not compress newly created files", async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-auto-off-"));
    tmpDirs.push(tmpDir);
    const app = obsidian.createMockApp(tmpDir);

    const plugin = new StonePressPlugin(app, { id: "stonepress" });
    plugin._data = { ...DEFAULT_SETTINGS, autoCompressDelayMs: 300 };
    await plugin.onload();
    assert.strictEqual(plugin.settings.autoCompressOnAdd, false);

    const compressedPaths = [];
    const origCompress = CompressionManager.prototype.compressItem;
    CompressionManager.prototype.compressItem = async function (item) {
      compressedPaths.push(item.file.path);
      return { file: item.file, status: "compressed", originalBytes: 100, newBytes: 50 };
    };

    try {
      const f = await createTempFile(app, tmpDir, "Notes/pasted.png");
      app.vault._trigger("create", f);
      await new Promise((r) => setTimeout(r, 480));
      assert.strictEqual(compressedPaths.length, 0);
    } finally {
      CompressionManager.prototype.compressItem = origCompress;
      plugin.onunload();
    }
  });

  test("ignores vault create events before workspace layout is ready", async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-auto-boot-"));
    tmpDirs.push(tmpDir);
    const app = obsidian.createMockApp(tmpDir);
    app.workspace._setLayoutReady(false);

    const plugin = new StonePressPlugin(app, { id: "stonepress" });
    plugin._data = {
      ...DEFAULT_SETTINGS,
      autoCompressOnAdd: true,
      autoCompressImages: true,
      autoCompressDelayMs: 300,
    };
    await plugin.onload();

    const compressedPaths = [];
    const origCompress = CompressionManager.prototype.compressItem;
    CompressionManager.prototype.compressItem = async function (item) {
      compressedPaths.push(item.file.path);
      return { file: item.file, status: "compressed", originalBytes: 100, newBytes: 50 };
    };

    try {
      const earlyFile = await createTempFile(app, tmpDir, "Assets/early.jpg");
      app.vault._trigger("create", earlyFile);
      await new Promise((r) => setTimeout(r, 450));
      assert.strictEqual(compressedPaths.length, 0, "Events before onLayoutReady must never trigger auto-compress");

      // Once layout is ready, newly added files DO trigger auto-compress
      app.workspace._setLayoutReady(true);
      const laterFile = await createTempFile(app, tmpDir, "Assets/later.jpg");
      app.vault._trigger("create", laterFile);
      for (let i = 0; i < 40 && compressedPaths.length === 0; i++) {
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.deepStrictEqual(compressedPaths, ["Assets/later.jpg"]);
    } finally {
      CompressionManager.prototype.compressItem = origCompress;
      plugin.onunload();
    }
  });

  test("respects per-type toggles (images on, videos/audio off) and runs silently in Status Bar without ProgressModal", async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-auto-types-"));
    tmpDirs.push(tmpDir);
    const app = obsidian.createMockApp(tmpDir);

    const plugin = new StonePressPlugin(app, { id: "stonepress" });
    plugin._data = {
      ...DEFAULT_SETTINGS,
      imageEngine: "canvas",
      autoCompressOnAdd: true,
      autoCompressImages: true,
      autoCompressVideos: false,
      autoCompressAudio: false,
      autoCompressDelayMs: 300,
    };
    await plugin.onload();

    const statusBar = plugin._statusBarItems[0];
    let statusBarWasVisibleDuringRun = false;
    const openedModals = [];
    obsidian.Modal._onOpenHook = (m) => openedModals.push(m);
    obsidian.Notice.history.length = 0;

    const compressedPaths = [];
    const origCompress = CompressionManager.prototype.compressItem;
    CompressionManager.prototype.compressItem = async function (item) {
      if (!statusBar.hasClass("is-hidden")) {
        statusBarWasVisibleDuringRun = true;
      }
      compressedPaths.push(item.file.path);
      return { file: item.file, status: "compressed", originalBytes: 1000, newBytes: 400 };
    };

    try {
      const img = await createTempFile(app, tmpDir, "Inbox/photo.jpg");
      const vid = await createTempFile(app, tmpDir, "Inbox/clip.mp4");
      const aud = await createTempFile(app, tmpDir, "Inbox/voice.m4a");

      app.vault._trigger("create", img);
      app.vault._trigger("create", vid);
      app.vault._trigger("create", aud);

      for (let i = 0; i < 40 && compressedPaths.length === 0; i++) {
        await new Promise((r) => setTimeout(r, 25));
      }
      await new Promise((r) => setTimeout(r, 200));

      assert.deepStrictEqual(compressedPaths, ["Inbox/photo.jpg"], "Only images should auto-compress");
      assert.strictEqual(statusBarWasVisibleDuringRun, true, "Status Bar must show live progress during auto-compress");
      assert(!openedModals.some((m) => m instanceof ProgressModal), "Auto-compress must NOT pop open ProgressModal");
      assert(statusBar.hasClass("is-hidden"), "Status Bar must hide cleanly after auto-compress finishes");
      assert.strictEqual(
        obsidian.Notice.history.length,
        1,
        "Auto-compress should show a completion Notice by default (autoCompressShowNotice: true)"
      );
      assert(obsidian.Notice.history[0].includes("Compressed: 1 file(s)"));
      assert(obsidian.Notice.history[0].includes("Saved:"));
    } finally {
      CompressionManager.prototype.compressItem = origCompress;
      obsidian.Modal._onOpenHook = null;
      plugin.onunload();
    }
  });

  test("ignores excluded folders (.trash, excludeFolders, .obsidian) and files already in HistoryManager", async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-auto-excl-"));
    tmpDirs.push(tmpDir);
    const app = obsidian.createMockApp(tmpDir);

    const plugin = new StonePressPlugin(app, { id: "stonepress" });
    plugin._data = {
      ...DEFAULT_SETTINGS,
      imageEngine: "canvas",
      excludeFolders: [".trash", "Templates"],
      autoCompressOnAdd: true,
      autoCompressImages: true,
      autoCompressDelayMs: 300,
    };
    await plugin.onload();

    const compressedPaths = [];
    const origCompress = CompressionManager.prototype.compressItem;
    CompressionManager.prototype.compressItem = async function (item) {
      compressedPaths.push(item.file.path);
      return { file: item.file, status: "compressed", originalBytes: 100, newBytes: 50 };
    };

    try {
      const inTrash = await createTempFile(app, tmpDir, ".trash/Inbox_Org/a.jpg");
      const inExcluded = await createTempFile(app, tmpDir, "Templates/b.jpg");
      const inConfig = await createTempFile(app, tmpDir, ".obsidian/c.jpg");
      const alreadyTracked = await createTempFile(app, tmpDir, "Inbox/tracked.jpg");

      await plugin.historyManager.record(alreadyTracked, 500, "img:canvas:q0.75");
      await plugin.historyManager.save();

      app.vault._trigger("create", inTrash);
      app.vault._trigger("create", inExcluded);
      app.vault._trigger("create", inConfig);
      app.vault._trigger("create", alreadyTracked);

      await new Promise((r) => setTimeout(r, 550));
      assert.strictEqual(compressedPaths.length, 0, "Excluded & already-tracked files must be skipped");
    } finally {
      CompressionManager.prototype.compressItem = origCompress;
      plugin.onunload();
    }
  });

  test("suppresses internal renames (.png -> .webp) and restoreOriginal so auto-compress never loops", async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-auto-sup-"));
    tmpDirs.push(tmpDir);
    const app = obsidian.createMockApp(tmpDir);

    const plugin = new StonePressPlugin(app, { id: "stonepress" });
    plugin._data = {
      ...DEFAULT_SETTINGS,
      imageEngine: "canvas",
      autoCompressOnAdd: true,
      autoCompressImages: true,
      autoCompressDelayMs: 300,
    };
    await plugin.onload();

    // 1. Simulate CompressionManager converting a.png -> a.webp and firing a create event for a.webp
    const origRename = app.fileManager.renameFile.bind(app.fileManager);
    app.fileManager.renameFile = async (file, newPath) => {
      await origRename(file, newPath);
      app.vault._trigger("create", file);
    };

    const compressedPaths = [];
    const origCompress = CompressionManager.prototype.compressItem;
    CompressionManager.prototype.compressItem = async function (item) {
      compressedPaths.push(item.file.path);
      if (item.file.path === "Pics/shot.png") {
        // Mimic internal conversion rename using manager's suppression hook
        this.onInternalPathWrite?.("Pics/shot.webp");
        await this.app.fileManager.renameFile(item.file, "Pics/shot.webp");
      }
      return { file: item.file, status: "compressed", originalBytes: 1000, newBytes: 400 };
    };

    try {
      const pngFile = await createTempFile(app, tmpDir, "Pics/shot.png", "ORIGINAL_PNG_CONTENT_123456");

      app.vault._trigger("create", pngFile);
      for (let i = 0; i < 40 && compressedPaths.length === 0; i++) {
        await new Promise((r) => setTimeout(r, 25));
      }
      await new Promise((r) => setTimeout(r, 500));
      assert.deepStrictEqual(compressedPaths, ["Pics/shot.png"], "Renamed .webp output must NOT re-trigger auto-compress");

      // 2. Plant backup and restore original (shot.webp -> shot.png fires create on shot.png) -> must NOT re-trigger auto-compress!
      await createTempFile(app, tmpDir, ".trash/Pics_Org/shot.png", "ORIGINAL_PNG_CONTENT_123456");
      const webpFile = app.vault.getAbstractFileByPath("Pics/shot.webp");
      assert(webpFile);
      const bm = new bundle.BackupManager(app, plugin.settings);
      await plugin.executeRestore(webpFile, bm);
      await new Promise((r) => setTimeout(r, 500));

      assert.strictEqual(webpFile.path, "Pics/shot.png");
      assert.deepStrictEqual(compressedPaths, ["Pics/shot.png"], "restoreOriginal must NOT re-trigger auto-compress");
    } finally {
      CompressionManager.prototype.compressItem = origCompress;
      app.fileManager.renameFile = origRename;
      plugin.onunload();
    }
  });

  test("onunload() clears all pending auto-compress timers cleanly", async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-auto-unload-"));
    tmpDirs.push(tmpDir);
    const app = obsidian.createMockApp(tmpDir);

    const plugin = new StonePressPlugin(app, { id: "stonepress" });
    plugin._data = {
      ...DEFAULT_SETTINGS,
      imageEngine: "canvas",
      autoCompressOnAdd: true,
      autoCompressImages: true,
      autoCompressDelayMs: 400,
    };
    await plugin.onload();

    const compressedPaths = [];
    const origCompress = CompressionManager.prototype.compressItem;
    CompressionManager.prototype.compressItem = async function (item) {
      compressedPaths.push(item.file.path);
      return { file: item.file, status: "compressed", originalBytes: 100, newBytes: 50 };
    };

    try {
      const f = await createTempFile(app, tmpDir, "Inbox/pending.jpg");
      app.vault._trigger("create", f);
      assert.strictEqual(plugin.pendingAutoTimers.size, 1);

      plugin.onunload();
      assert.strictEqual(plugin.pendingAutoTimers.size, 0, "onunload() must clear pendingAutoTimers");

      await new Promise((r) => setTimeout(r, 550));
      assert.strictEqual(compressedPaths.length, 0, "Cleared timer must never fire compression after unload");
    } finally {
      CompressionManager.prototype.compressItem = origCompress;
    }
  });

  test("silent auto-compress surfaces failure Notice and rate-limited PNG->WebP tip Notice when PNG is skipped", async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-auto-notices-"));
    tmpDirs.push(tmpDir);
    const app = obsidian.createMockApp(tmpDir);

    const plugin = new StonePressPlugin(app, { id: "stonepress" });
    plugin._data = {
      ...DEFAULT_SETTINGS,
      imageEngine: "canvas",
      convertImagesToWebp: false,
      autoCompressOnAdd: true,
      autoCompressImages: true,
      autoCompressDelayMs: 300,
    };
    await plugin.onload();

    const origCompress = CompressionManager.prototype.compressItem;
    CompressionManager.prototype.compressItem = async function (item) {
      if (item.file.name.startsWith("fail")) {
        return { file: item.file, status: "failed", originalBytes: 100, newBytes: 100, reason: "Boom" };
      }
      return {
        file: item.file,
        status: "skipped",
        originalBytes: 100,
        newBytes: 100,
        reason: "Compressed file is not smaller",
      };
    };

    try {
      // 1. Pasted PNG skipped with convertImagesToWebp: false -> emits concise WebP tip Notice
      obsidian.Notice.history.length = 0;
      const png = await createTempFile(app, tmpDir, "Inbox/screen.png");
      await plugin.runCompressionBatch([{ file: png, type: "image", size: png.stat.size }], { silent: true });
      assert.strictEqual(obsidian.Notice.history.length, 1);
      assert(obsidian.Notice.history[0].includes("Skipped PNG (not smaller)"));
      assert(
        obsidian.Notice.history[0].includes(
          'Tip: Enable "Convert JPG and PNG to WebP".'
        )
      );

      // Second skipped PNG right away is rate-limited (no spam)
      await plugin.runCompressionBatch([{ file: png, type: "image", size: png.stat.size }], { silent: true });
      assert.strictEqual(obsidian.Notice.history.length, 1);

      // 2. Failure in silent mode STILL emits summary Notice so errors are never hidden
      obsidian.Notice.history.length = 0;
      const bad = await createTempFile(app, tmpDir, "Inbox/fail.jpg");
      await plugin.runCompressionBatch([{ file: bad, type: "image", size: bad.stat.size }], { silent: true });
      assert.strictEqual(obsidian.Notice.history.length, 1);
      assert(obsidian.Notice.history[0].includes("Failed: 1"));

      // 3. With autoCompressShowNotice: false, normal success stays completely silent (0 Notices)
      plugin.settings.autoCompressShowNotice = false;
      CompressionManager.prototype.compressItem = async function (item) {
        return { file: item.file, status: "compressed", originalBytes: 1000, newBytes: 400 };
      };
      obsidian.Notice.history.length = 0;
      const quietOk = await createTempFile(app, tmpDir, "Inbox/quiet.jpg");
      await plugin.runCompressionBatch([{ file: quietOk, type: "image", size: quietOk.stat.size }], { silent: true });
      assert.strictEqual(
        obsidian.Notice.history.length,
        0,
        "When autoCompressShowNotice is false, auto-compress success must remain silent"
      );
    } finally {
      CompressionManager.prototype.compressItem = origCompress;
      plugin.onunload();
    }
  });
});
