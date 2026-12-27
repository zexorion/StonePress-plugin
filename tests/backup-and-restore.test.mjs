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
  BackupManager,
  CompressionManager,
  HistoryManager,
  RestoreConfirmModal,
  StonePressPlugin,
  buildBackupFolderLabel,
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

describe("Collision-safe backups & one-click restore", () => {
  test("buildBackupFolderLabel prevents nested & root/Root folder collisions while preserving single-level labels", () => {
    assert.strictEqual(buildBackupFolderLabel(""), "__root_Org");
    assert.strictEqual(buildBackupFolderLabel("/"), "__root_Org");
    assert.strictEqual(buildBackupFolderLabel("Root"), "Root_Org");
    assert.notStrictEqual(
      buildBackupFolderLabel(""),
      buildBackupFolderLabel("Root"),
      "Root files ('') must not collide with a literal 'Root/' folder"
    );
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

    // Atomic backupOriginal (buffer path) also writes cleanly with zero stray temp files
    await fsp.mkdir(path.join(tmpDir, "CanvasDir"), { recursive: true });
    await fsp.writeFile(path.join(tmpDir, "CanvasDir/b.png"), bytes1);
    app.vault._refreshFilesFromDisk();
    const f3 = app.vault.getAbstractFileByPath("CanvasDir/b.png");
    const label3 = await bm.backupOriginal(f3, bytes1.buffer.slice(bytes1.byteOffset, bytes1.byteOffset + bytes1.byteLength));
    assert.strictEqual(label3, "CanvasDir_Org");
    assert.deepStrictEqual(
      fs.readFileSync(path.join(tmpDir, ".trash/CanvasDir_Org/b.png")),
      bytes1
    );
    for (const dir of ["Projects_Org", "Archive__Projects_Org", "CanvasDir_Org"]) {
      const leftovers = fs
        .readdirSync(path.join(tmpDir, ".trash", dir))
        .filter((f) => f.includes(".stonepress-tmp-"));
      assert.strictEqual(leftovers.length, 0, `No stray temp files in ${dir}`);
    }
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

      // Already-restored file (same ext & size, no history) -> restoreSingleFile refuses cleanly without modal
      opened.length = 0;
      obsidian.Notice.history.length = 0;
      app.vault._syncFileStat(file);
      await plugin.restoreSingleFile(file);
      assert.strictEqual(opened.length, 0, "Already-restored file must not open restore modal");
      assert(
        obsidian.Notice.history.some((m) => m.includes("already matches its original backup")),
        "Should inform user that file already matches backup"
      );

      // Same-size file WITH a tracked history entry (e.g. skipIfLarger: false) IS still restorable
      await plugin.historyManager.record(file, origBytes.length, "img:canvas:q0.75");
      const bmCheck = new BackupManager(app, plugin.settings);
      assert.strictEqual(bmCheck.canRestoreFromBackupSync(file, plugin.historyManager), true);
      assert.strictEqual(await bmCheck.canRestoreFromBackup(file, plugin.historyManager), true);
      plugin.historyManager.remove(file.path);

      // Compressed untracked/legacy file (smaller than backup, no history) -> prompts confirmation modal showing backup path
      await fsp.writeFile(path.join(tmpDir, "Docs/pic.jpg"), Buffer.from("SMALL_UNTRACKED"));
      app.vault._syncFileStat(file);
      opened.length = 0;
      await plugin.restoreSingleFile(file);
      assert.strictEqual(opened.length, 1, "Untracked/legacy compressed restore must show confirmation modal");
      assert(opened[0] instanceof RestoreConfirmModal);
      const modalText = opened[0].contentEl.findAll(() => true).map((e) => e.textContent).join(" ");
      assert(modalText.includes(".trash/Docs_Org/pic.jpg"), "Modal must display backup path");
      opened[0].close();

      // Command Palette restoreActiveOrNoteMedia skips already-restored files in note
      await fsp.writeFile(path.join(tmpDir, "Docs/pic.jpg"), origBytes);
      app.vault._syncFileStat(file);
      const noteFile = new obsidian.TFile(app.vault, "Docs/note.md", { ctime: 1, mtime: 1, size: 20 });
      await fsp.writeFile(path.join(tmpDir, "Docs/note.md"), "![[pic.jpg]]");
      app.vault._registerFile(noteFile);
      const origGetActive = app.workspace.getActiveFile;
      const origResolve = app.metadataCache.getFirstLinkpathDest;
      app.workspace.getActiveFile = () => noteFile;
      app.metadataCache.getFirstLinkpathDest = () => file;
      opened.length = 0;
      obsidian.Notice.history.length = 0;
      try {
        await plugin.restoreActiveOrNoteMedia();
        assert.strictEqual(opened.length, 0, "Command Palette must not offer already-restored media");
        assert(
          obsidian.Notice.history.some((m) => m.includes("No restorable media backups found")),
          "Command Palette should report no restorable backups when already restored"
        );
      } finally {
        app.workspace.getActiveFile = origGetActive;
        app.metadataCache.getFirstLinkpathDest = origResolve;
      }
    } finally {
      obsidian.Modal._onOpenHook = null;
    }
  });

  test("root files ('') vs literal Root/ folder never collide, while legacy Root_Org still resolves for root files", async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-root-"));
    tmpDirs.push(tmpDir);

    await fsp.mkdir(path.join(tmpDir, "Root"), { recursive: true });
    const rootBytes = Buffer.from("VAULT_ROOT_FILE_CONTENT_111111");
    const rootFolderBytes = Buffer.from("LITERAL_ROOT_FOLDER_FILE_22222");
    await fsp.writeFile(path.join(tmpDir, "cover.png"), rootBytes);
    await fsp.writeFile(path.join(tmpDir, "Root/cover.png"), rootFolderBytes);

    const app = obsidian.createMockApp(tmpDir);
    app.vault._refreshFilesFromDisk();
    const bm = new BackupManager(app, DEFAULT_SETTINGS);

    const fRoot = app.vault.getAbstractFileByPath("cover.png");
    const fFolder = app.vault.getAbstractFileByPath("Root/cover.png");

    const l1 = await bm.backupOriginalFromDisk(fRoot, app.vault.adapter.getFullPath(fRoot.path));
    const l2 = await bm.backupOriginalFromDisk(fFolder, app.vault.adapter.getFullPath(fFolder.path));
    assert.strictEqual(l1, "__root_Org");
    assert.strictEqual(l2, "Root_Org");
    assert.deepStrictEqual(fs.readFileSync(path.join(tmpDir, ".trash/__root_Org/cover.png")), rootBytes);
    assert.deepStrictEqual(fs.readFileSync(path.join(tmpDir, ".trash/Root_Org/cover.png")), rootFolderBytes);

    // Legacy Root_Org fallback still works for a root file when no Root/<file> exists
    await fsp.mkdir(path.join(tmpDir, ".trash/Root_Org"), { recursive: true });
    await fsp.writeFile(path.join(tmpDir, "oldroot.m4a"), Buffer.from("SMALL"));
    await fsp.writeFile(path.join(tmpDir, ".trash/Root_Org/oldroot.m4a"), Buffer.from("BIG_LEGACY_ROOT_BACKUP"));
    app.vault._refreshFilesFromDisk();
    const legacyRootFile = app.vault.getAbstractFileByPath("oldroot.m4a");
    const legacyMatch = await bm.findBackupForFile(legacyRootFile);
    assert(legacyMatch && legacyMatch.backupPath === ".trash/Root_Org/oldroot.m4a");
  });

  test("restoreOriginal -> lookup returns alreadyCompressed: false -> compressBatch re-compresses cleanly & hides restore menu when restored", { skip: !HAS_FFMPEG }, async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-rst-recomp-"));
    tmpDirs.push(tmpDir);

    await fsp.mkdir(path.join(tmpDir, "Audio"), { recursive: true });
    execFileSync(
      "ffmpeg",
      ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "anoisesrc=color=pink:duration=3:amplitude=0.4", "-ac", "2", "-c:a", "aac", "-b:a", "256k", path.join(tmpDir, "Audio/note.m4a")],
      { stdio: "pipe" }
    );

    const app = obsidian.createMockApp(tmpDir);
    app.vault._refreshFilesFromDisk();
    const bm = new BackupManager(app, DEFAULT_SETTINGS);
    const history = new HistoryManager(app, DEFAULT_SETTINGS, "stonepress");
    await history.load();
    const cm = new CompressionManager(app, DEFAULT_SETTINGS, history);

    const file = app.vault.getAbstractFileByPath("Audio/note.m4a");

    // 1. Compress
    const s1 = await cm.compressBatch([{ file, type: "audio", size: file.stat.size }]);
    assert.strictEqual(s1.compressed, 1);
    app.vault._syncFileStat(file);
    assert.strictEqual(bm.canRestoreFromBackupSync(file), true, "Compressed file should show Restore menu");

    // 2. Restore original
    const rst = await bm.restoreOriginal(file, history);
    assert.strictEqual(rst.restored, true);
    app.vault._syncFileStat(file);
    assert.strictEqual(bm.canRestoreFromBackupSync(file), false, "Already-restored file (same ext & size) must hide Restore menu");

    // 3. Lookup must return alreadyCompressed: false (strict < size check)
    const lookup = await history.lookup(file, bm);
    assert.strictEqual(lookup.alreadyCompressed, false, "Restored file must NOT be treated as already compressed");

    // 4. Re-compress without forceRecompress succeeds cleanly
    const s2 = await cm.compressBatch([{ file, type: "audio", size: file.stat.size }]);
    assert.strictEqual(s2.compressed, 1, "Restored file must compress cleanly without forceRecompress");
  });

  test("legacy backup migration: forceRecompress on Nested/Sub/pic.webp preserves legacy .trash/Sub_Org/pic.png", { skip: !HAS_FFMPEG }, async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-legacy-mig-"));
    tmpDirs.push(tmpDir);

    await fsp.mkdir(path.join(tmpDir, "Nested/Sub"), { recursive: true });
    await fsp.mkdir(path.join(tmpDir, ".trash/Sub_Org"), { recursive: true });

    // Create real WebP + real PNG original in legacy backup location
    const webpPath = path.join(tmpDir, "Nested/Sub/pic.webp");
    const legacyPngPath = path.join(tmpDir, ".trash/Sub_Org/pic.png");
    execFileSync(
      "ffmpeg",
      ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=640x480:duration=1", "-frames:v", "1", "-c:v", "libwebp", "-lossless", "1", webpPath],
      { stdio: "pipe" }
    );
    const origPngBytes = Buffer.from("TRUE_ORIGINAL_PNG_BYTES_PRE_CONVERSION_9876543210");
    await fsp.writeFile(legacyPngPath, origPngBytes);

    const app = obsidian.createMockApp(tmpDir);
    app.vault._refreshFilesFromDisk();
    const settings = { ...DEFAULT_SETTINGS, imageEngine: "ffmpeg", imageQuality: 0.4 };
    const bm = new BackupManager(app, settings);
    const history = new HistoryManager(app, settings, "stonepress");
    await history.load();
    const cm = new CompressionManager(app, settings, history);

    const webpFile = app.vault.getAbstractFileByPath("Nested/Sub/pic.webp");
    const res = await cm.compressBatch([
      { file: webpFile, type: "image", size: webpFile.stat.size, forceRecompress: true },
    ]);
    assert.strictEqual(res.compressed, 1);

    // Must NOT have created .trash/Nested__Sub_Org/pic.webp!
    assert.strictEqual(
      fs.existsSync(path.join(tmpDir, ".trash/Nested__Sub_Org/pic.webp")),
      false,
      "forceRecompress must NOT write a new backup of already-compressed webp when legacy Sub_Org/pic.png exists"
    );

    // Restoring restores the true original PNG bytes and .png extension
    const rst = await bm.restoreOriginal(webpFile, history);
    assert.strictEqual(rst.restored, true);
    assert.strictEqual(rst.restoredPath, "Nested/Sub/pic.png");
    assert.strictEqual(rst.backupPath, ".trash/Sub_Org/pic.png");
    assert.deepStrictEqual(fs.readFileSync(path.join(tmpDir, "Nested/Sub/pic.png")), origPngBytes);
  });

  test("restoreOriginal rolls back on renameFile failure and survives non-fatal history save error", async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-rst-rb-"));
    tmpDirs.push(tmpDir);

    await fsp.mkdir(path.join(tmpDir, "Pics"), { recursive: true });
    await fsp.mkdir(path.join(tmpDir, ".trash/Pics_Org"), { recursive: true });
    const webpBytes = Buffer.from("COMPRESSED_WEBP_BEFORE_RESTORE");
    const pngBytes = Buffer.from("ORIGINAL_PNG_BACKUP_BYTES_1234567890");
    await fsp.writeFile(path.join(tmpDir, "Pics/item.webp"), webpBytes);
    await fsp.writeFile(path.join(tmpDir, ".trash/Pics_Org/item.png"), pngBytes);

    const app = obsidian.createMockApp(tmpDir);
    app.vault._refreshFilesFromDisk();
    const bm = new BackupManager(app, DEFAULT_SETTINGS);
    const history = new HistoryManager(app, DEFAULT_SETTINGS, "stonepress");
    await history.load();
    const file = app.vault.getAbstractFileByPath("Pics/item.webp");

    // 1. Failing renameFile rolls back to pre-restore webp bytes
    const origRename = app.fileManager.renameFile.bind(app.fileManager);
    app.fileManager.renameFile = async () => {
      throw new Error("Simulated restore rename failure");
    };
    await assert.rejects(() => bm.restoreOriginal(file, history), /Simulated restore rename failure/);
    assert.deepStrictEqual(
      fs.readFileSync(path.join(tmpDir, "Pics/item.webp")),
      webpBytes,
      "Pre-restore bytes must be rolled back when renameFile throws during restore"
    );
    app.fileManager.renameFile = origRename;

    // 2. Non-fatal history.saveIfDirty error does not falsely fail restore
    await history.record(file, pngBytes.length, "img:canvas:q0.75:webp");
    history.saveIfDirty = async () => {
      throw new Error("Simulated history write failure");
    };
    const okRes = await bm.restoreOriginal(file, history);
    assert.strictEqual(okRes.restored, true);
    assert.strictEqual(okRes.restoredPath, "Pics/item.png");
    assert.deepStrictEqual(fs.readFileSync(path.join(tmpDir, "Pics/item.png")), pngBytes);
  });
});
