import assert from "node:assert/strict";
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
  BackupManager,
  HistoryManager,
  RestoreConfirmModal,
  StonePressPlugin,
  buildBackupFolderLabel,
} = bundle;

const tmpDirs = [];

after(async () => {
  for (const dir of tmpDirs) {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

describe("Collision-safe backups & one-click restore", () => {
  test("buildBackupFolderLabel prevents nested folder collisions while preserving single-level labels", () => {
    assert.strictEqual(buildBackupFolderLabel(""), "Root_Org");
    assert.strictEqual(buildBackupFolderLabel("/"), "Root_Org");
    assert.strictEqual(buildBackupFolderLabel("Projects"), "Projects_Org");
    assert.strictEqual(
      buildBackupFolderLabel("Archive/Projects"),
      "Archive__Projects_Org"
    );

    // Disambiguates A__pics vs A/pics (must never collide)
    assert.strictEqual(buildBackupFolderLabel("A/pics"), "A__pics_Org");
    const literalDunder = buildBackupFolderLabel("A__pics");
    assert.notStrictEqual(literalDunder, "A__pics_Org");
    assert(literalDunder.endsWith("_Org"));

    // Folders ending with _Org do not collide with base folder name
    assert.strictEqual(buildBackupFolderLabel("Photos"), "Photos_Org");
    assert.strictEqual(buildBackupFolderLabel("Photos_Org"), "Photos_Org_Org");
    assert.notStrictEqual(
      buildBackupFolderLabel("Photos_Org"),
      buildBackupFolderLabel("Photos")
    );
    assert.notStrictEqual(
      buildBackupFolderLabel("A/pics_Org"),
      buildBackupFolderLabel("A__pics_Org")
    );

    // Long nested paths get bounded with hash suffix
    const longPath = "FolderA/FolderB/FolderC/FolderD/FolderE/FolderF/FolderG/FolderH/FolderI/FolderJ/FolderK/Sub";
    const longLabel = buildBackupFolderLabel(longPath);
    assert(longLabel.length < 110);
    assert(longLabel.endsWith("_Org"));
  });

  test("same filename in Projects/a.png vs Archive/Projects/a.png does not collide in backup folder", async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-bkp-"));
    tmpDirs.push(tmpDir);

    await fsp.mkdir(path.join(tmpDir, "Projects"), { recursive: true });
    await fsp.mkdir(path.join(tmpDir, "Archive/Projects"), { recursive: true });
    const bytes1 = Buffer.from("ORIGINAL_PROJECTS_A_PNG_DATA_11111");
    const bytes2 = Buffer.from("ORIGINAL_ARCHIVE_PROJECTS_A_PNG_DATA_22222");
    await fsp.writeFile(path.join(tmpDir, "Projects/a.png"), bytes1);
    await fsp.writeFile(path.join(tmpDir, "Archive/Projects/a.png"), bytes2);

    const app = obsidian.createMockApp(tmpDir);
    app.vault._refreshFilesFromDisk();
    const bm = new BackupManager(app, DEFAULT_SETTINGS);

    const f1 = app.vault.getAbstractFileByPath("Projects/a.png");
    const f2 = app.vault.getAbstractFileByPath("Archive/Projects/a.png");

    const label1 = await bm.backupOriginalFromDisk(f1, app.vault.adapter.getFullPath(f1.path));
    const label2 = await bm.backupOriginalFromDisk(f2, app.vault.adapter.getFullPath(f2.path));

    assert.strictEqual(label1, "Projects_Org");
    assert.strictEqual(label2, "Archive__Projects_Org");
    assert.deepStrictEqual(
      fs.readFileSync(path.join(tmpDir, ".trash/Projects_Org/a.png")),
      bytes1
    );
    assert.deepStrictEqual(
      fs.readFileSync(path.join(tmpDir, ".trash/Archive__Projects_Org/a.png")),
      bytes2
    );
  });

  test("findBackupForFile falls back to legacy <Parent>_Org and restores same-ext, webp->png, and mp3->wav", async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-rst-"));
    tmpDirs.push(tmpDir);

    await fsp.mkdir(path.join(tmpDir, "Nested/Sub"), { recursive: true });
    await fsp.mkdir(path.join(tmpDir, ".trash/Sub_Org"), { recursive: true });
    await fsp.mkdir(path.join(tmpDir, ".trash/Nested__Sub_Org"), { recursive: true });

    // Legacy location backup for Nested/Sub/legacy.m4a -> .trash/Sub_Org/legacy.m4a
    const origLegacy = Buffer.from("LEGACY_ORIGINAL_AUDIO_BYTES_1234567890");
    await fsp.writeFile(path.join(tmpDir, "Nested/Sub/legacy.m4a"), Buffer.from("COMPRESSED"));
    await fsp.writeFile(path.join(tmpDir, ".trash/Sub_Org/legacy.m4a"), origLegacy);

    // Converted webp -> png backup
    const origPng = Buffer.from("ORIGINAL_PNG_BYTES_ABCDEFGHIJKL");
    await fsp.writeFile(path.join(tmpDir, "Nested/Sub/shot.webp"), Buffer.from("SMALL_WEBP"));
    await fsp.writeFile(path.join(tmpDir, ".trash/Nested__Sub_Org/shot.png"), origPng);

    // Converted mp3 -> wav backup
    const origWav = Buffer.from("RIFF_ORIGINAL_WAV_BYTES_9999999999");
    await fsp.writeFile(path.join(tmpDir, "Nested/Sub/voice.mp3"), Buffer.from("SMALL_MP3"));
    await fsp.writeFile(path.join(tmpDir, ".trash/Nested__Sub_Org/voice.wav"), origWav);

    const app = obsidian.createMockApp(tmpDir);
    app.vault._refreshFilesFromDisk();
    const bm = new BackupManager(app, DEFAULT_SETTINGS);
    const history = new HistoryManager(app, DEFAULT_SETTINGS, "stonepress");
    await history.load();

    // Seed history entries for all 3
    const legacyFile = app.vault.getAbstractFileByPath("Nested/Sub/legacy.m4a");
    const webpFile = app.vault.getAbstractFileByPath("Nested/Sub/shot.webp");
    const mp3File = app.vault.getAbstractFileByPath("Nested/Sub/voice.mp3");
    await history.record(legacyFile, origLegacy.length, "m4a:64k:mono");
    await history.record(webpFile, origPng.length, "img:canvas:q0.75:webp");
    await history.record(mp3File, origWav.length, "mp3:64k:mono");
    await history.save();

    // 1. Legacy location match & same-ext restore (backup remains intact after restore)
    assert.strictEqual(bm.hasBackupSync(legacyFile), true);
    const missingFile = new obsidian.TFile(app.vault, "Nested/Sub/no-backup.m4a", { ctime: 1, mtime: 1, size: 10 });
    assert.strictEqual(bm.hasBackupSync(missingFile), false);

    const matchLegacy = await bm.findBackupForFile(legacyFile);
    assert(matchLegacy && matchLegacy.isLegacyLocation === true);
    const res1 = await bm.restoreOriginal(legacyFile, history);
    assert.strictEqual(res1.restored, true);
    assert.strictEqual(res1.restoredPath, "Nested/Sub/legacy.m4a");
    assert.strictEqual(res1.backupName, "legacy.m4a");
    assert.deepStrictEqual(fs.readFileSync(path.join(tmpDir, "Nested/Sub/legacy.m4a")), origLegacy);
    assert(fs.existsSync(path.join(tmpDir, ".trash/Sub_Org/legacy.m4a")), "Backup file must stay intact after restore");
    assert.strictEqual(history.getEntry("Nested/Sub/legacy.m4a"), undefined);

    // 2. Converted webp -> png restore + link-safe rename
    const res2 = await bm.restoreOriginal(webpFile, history);
    assert.strictEqual(res2.restored, true);
    assert.strictEqual(res2.restoredPath, "Nested/Sub/shot.png");
    assert.strictEqual(webpFile.path, "Nested/Sub/shot.png");
    assert.deepStrictEqual(fs.readFileSync(path.join(tmpDir, "Nested/Sub/shot.png")), origPng);
    assert.strictEqual(history.getEntry("Nested/Sub/shot.webp"), undefined);
    assert.strictEqual(history.getEntry("Nested/Sub/shot.png"), undefined);

    // 3. Converted mp3 -> wav restore + link-safe rename
    const res3 = await bm.restoreOriginal(mp3File, history);
    assert.strictEqual(res3.restored, true);
    assert.strictEqual(res3.restoredPath, "Nested/Sub/voice.wav");
    assert.strictEqual(mp3File.path, "Nested/Sub/voice.wav");
    assert.deepStrictEqual(fs.readFileSync(path.join(tmpDir, "Nested/Sub/voice.wav")), origWav);
    assert.strictEqual(history.getEntry("Nested/Sub/voice.mp3"), undefined);
  });

  test("externally modified file prompts RestoreConfirmModal before overwriting", async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-ext-"));
    tmpDirs.push(tmpDir);

    await fsp.mkdir(path.join(tmpDir, "Docs"), { recursive: true });
    await fsp.mkdir(path.join(tmpDir, ".trash/Docs_Org"), { recursive: true });
    const origBytes = Buffer.from("ORIGINAL_DOC_IMAGE_BYTES_1234567890");
    await fsp.writeFile(path.join(tmpDir, "Docs/pic.jpg"), Buffer.from("COMPRESSED_PIC"));
    await fsp.writeFile(path.join(tmpDir, ".trash/Docs_Org/pic.jpg"), origBytes);

    const app = obsidian.createMockApp(tmpDir);
    app.vault._refreshFilesFromDisk();
    const plugin = new StonePressPlugin(app, { id: "stonepress" });
    plugin._data = { ...DEFAULT_SETTINGS };
    await plugin.onload();

    const file = app.vault.getAbstractFileByPath("Docs/pic.jpg");
    await plugin.historyManager.record(file, origBytes.length, "img:canvas:q0.75");
    await plugin.historyManager.save();

    // Modify file externally after compression
    const editedBytes = Buffer.from("USER_EDITED_IMAGE_AFTER_COMPRESSION");
    await fsp.writeFile(path.join(tmpDir, "Docs/pic.jpg"), editedBytes);
    app.vault._syncFileStat(file);

    const opened = [];
    obsidian.Modal._onOpenHook = (m) => opened.push(m);
    try {
      await plugin.restoreSingleFile(file);
      assert.strictEqual(opened.length, 1);
      assert(opened[0] instanceof RestoreConfirmModal);

      // Cancel preserves external edits
      const cancelBtn = opened[0].contentEl.findOne((e) => e.tagName === "BUTTON" && e.textContent === "Cancel");
      assert(cancelBtn && cancelBtn.focused, "Cancel must be focused by default");
      cancelBtn.click();
      assert.deepStrictEqual(fs.readFileSync(path.join(tmpDir, "Docs/pic.jpg")), editedBytes);

      // Confirm restores original and clears history entry
      opened.length = 0;
      await plugin.restoreSingleFile(file);
      const restoreBtn = opened[0].contentEl.findOne((e) => e.tagName === "BUTTON" && e.textContent === "Restore anyway");
      restoreBtn.click();
      for (let i = 0; i < 30 && plugin.historyManager.getEntry("Docs/pic.jpg"); i++) {
        await new Promise((r) => setTimeout(r, 15));
      }
      assert.deepStrictEqual(fs.readFileSync(path.join(tmpDir, "Docs/pic.jpg")), origBytes);
      assert.strictEqual(plugin.historyManager.getEntry("Docs/pic.jpg"), undefined);
      assert(fs.existsSync(path.join(tmpDir, ".trash/Docs_Org/pic.jpg")), "Backup file must remain intact");

      // Legacy / untracked restore (no history entry) ALSO prompts confirmation modal showing backup path & size
      opened.length = 0;
      await plugin.restoreSingleFile(file);
      assert.strictEqual(opened.length, 1, "Untracked/legacy restore must show confirmation modal");
      assert(opened[0] instanceof RestoreConfirmModal);
      const modalText = opened[0].contentEl.findAll(() => true).map((e) => e.textContent).join(" ");
      assert(modalText.includes(".trash/Docs_Org/pic.jpg"), "Modal must display backup path");
      opened[0].close();
    } finally {
      obsidian.Modal._onOpenHook = null;
    }
  });
});
