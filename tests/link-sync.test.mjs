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
  SelectionModal,
  StonePressPlugin,
  renameFileAndSyncOpenEditors,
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

describe("Live editor flush & post-rename link sync", () => {
  test("exact test2 repro: unsaved pasted PNG embed in open editor updates in both editor RAM & disk after auto-compress", { skip: !HAS_FFMPEG }, async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-test2-"));
    tmpDirs.push(tmpDir);

    // Disk testing.md is still EMPTY while open CodeMirror editor holds the pasted embed in RAM
    const noteDiskPath = path.join(tmpDir, "testing.md");
    await fsp.writeFile(noteDiskPath, "");

    const pngName = "Pasted image 20261227040354.png";
    const pngDiskPath = path.join(tmpDir, pngName);
    execFileSync(
      "ffmpeg",
      [
        "-y", "-loglevel", "error",
        "-f", "lavfi", "-i", "testsrc2=size=640x480:duration=1",
        "-frames:v", "1",
        pngDiskPath,
      ],
      { stdio: "pipe" }
    );

    const app = obsidian.createMockApp(tmpDir);
    app.vault._refreshFilesFromDisk();

    const noteFile = app.vault.getAbstractFileByPath("testing.md");
    const pngFile = app.vault.getAbstractFileByPath(pngName);
    assert(noteFile && pngFile);

    // Open unsaved MarkdownView holding pasted link; metadataCache.resolvedLinks is EMPTY!
    const leaf = app.workspace._openMarkdownLeaf(
      noteFile,
      `# Notes\n\n![[${pngName}]]\n`
    );
    app.metadataCache.resolvedLinks = {};

    const plugin = new StonePressPlugin(app, { id: "stonepress" });
    plugin._data = {
      ...DEFAULT_SETTINGS,
      imageEngine: "ffmpeg",
      imageQuality: 0.6,
      convertImagesToWebp: true,
      autoCompressOnAdd: true,
      autoCompressImages: true,
      autoCompressDelayMs: 300,
    };
    await plugin.onload();

    try {
      app.vault._trigger("create", pngFile);

      const expectedWebp = "Pasted image 20261227040354.webp";
      for (let i = 0; i < 120 && !fs.existsSync(path.join(tmpDir, expectedWebp)); i++) {
        await new Promise((r) => setTimeout(r, 25));
      }
      // Wait briefly for post-rename editor sync + save to finish
      for (let i = 0; i < 40 && !leaf.view.editor.getValue().includes(expectedWebp); i++) {
        await new Promise((r) => setTimeout(r, 25));
      }

      assert(fs.existsSync(path.join(tmpDir, expectedWebp)), "Converted .webp file must exist");
      assert.strictEqual(
        leaf.view.editor.getValue(),
        `# Notes\n\n![[${expectedWebp}]]\n`,
        "Live editor RAM buffer must have updated link to .webp"
      );
      assert.strictEqual(
        fs.readFileSync(noteDiskPath, "utf8"),
        `# Notes\n\n![[${expectedWebp}]]\n`,
        "testing.md on disk must have updated link to .webp"
      );
    } finally {
      plugin.onunload();
    }
  });

  test("rich wikilink and markdown link formats update accurately while keeping surrounding unsaved text intact", async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-links-"));
    tmpDirs.push(tmpDir);

    await fsp.mkdir(path.join(tmpDir, "folder"), { recursive: true });
    await fsp.writeFile(path.join(tmpDir, "note.md"), "");
    await fsp.writeFile(path.join(tmpDir, "folder/Pasted image 1.png"), Buffer.from("PNG_BYTES"));

    const app = obsidian.createMockApp(tmpDir);
    app.vault._refreshFilesFromDisk();

    const noteFile = app.vault.getAbstractFileByPath("note.md");
    const imgFile = app.vault.getAbstractFileByPath("folder/Pasted image 1.png");

    const initialEditorText = [
      "Unsaved intro typing...",
      "![[folder/Pasted image 1.png|450]]",
      "[[Pasted image 1.png#sub|Alias]]",
      '![alt](Pasted%20image%201.png "Title")',
      "![](<Pasted image 1.png>)",
      "![other](other/Pasted%20image%201.png)",
      "Unsaved outro typing!",
    ].join("\n");

    const leaf = app.workspace._openMarkdownLeaf(noteFile, initialEditorText);
    app.metadataCache.resolvedLinks = {};

    await renameFileAndSyncOpenEditors(
      app,
      imgFile,
      "folder/Pasted image 1.png",
      "folder/Pasted image 1.webp"
    );

    const expected = [
      "Unsaved intro typing...",
      "![[folder/Pasted image 1.webp|450]]",
      "[[Pasted image 1.webp#sub|Alias]]",
      '![alt](Pasted%20image%201.webp "Title")',
      "![](<Pasted image 1.webp>)",
      "![other](other/Pasted%20image%201.png)",
      "Unsaved outro typing!",
    ].join("\n");

    assert.strictEqual(leaf.view.editor.getValue(), expected);
    assert.strictEqual(fs.readFileSync(path.join(tmpDir, "note.md"), "utf8"), expected);
    assert.strictEqual(
      leaf.view.editor._replaceRangeCalls.length,
      4,
      "Should apply 4 targeted replaceRange edits (skipping unrelated other/ folder)"
    );
  });

  test("manual compressActiveNote flushes unsaved editor before scanNote, compresses, and updates link", { skip: !HAS_FFMPEG }, async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-manual-"));
    tmpDirs.push(tmpDir);

    await fsp.writeFile(path.join(tmpDir, "draft.md"), "");
    execFileSync(
      "ffmpeg",
      [
        "-y", "-loglevel", "error",
        "-f", "lavfi", "-i", "testsrc2=size=640x480:duration=1",
        "-frames:v", "1",
        path.join(tmpDir, "clip shot.png"),
      ],
      { stdio: "pipe" }
    );

    const app = obsidian.createMockApp(tmpDir);
    app.vault._refreshFilesFromDisk();

    const draftFile = app.vault.getAbstractFileByPath("draft.md");
    const pngFile = app.vault.getAbstractFileByPath("clip shot.png");
    const leaf = app.workspace._openMarkdownLeaf(
      draftFile,
      "Draft text\n![[clip shot.png]]\n"
    );

    app.workspace.getActiveFile = () => draftFile;
    app.metadataCache.getFirstLinkpathDest = (link) =>
      link === "clip shot.png" ? pngFile : null;

    const plugin = new StonePressPlugin(app, { id: "stonepress" });
    plugin._data = {
      ...DEFAULT_SETTINGS,
      imageEngine: "ffmpeg",
      imageQuality: 0.6,
      convertImagesToWebp: true,
    };
    await plugin.onload();

    const openedModals = [];
    obsidian.Modal._onOpenHook = (m) => openedModals.push(m);

    try {
      await plugin.compressActiveNote();
      // Disk was flushed before scanNote, so SelectionModal opened with clip shot.png
      assert.strictEqual(leaf.view.saveCount >= 1, true);
      const selModal = openedModals.find((m) => m instanceof SelectionModal);
      assert(selModal, "SelectionModal must open after flushing unsaved editor");

      const cta = selModal.contentEl.findOne((e) => e.tagName === "BUTTON" && e.hasClass("mod-cta"));
      cta.click();

      for (let i = 0; i < 120 && !fs.existsSync(path.join(tmpDir, "clip shot.webp")); i++) {
        await new Promise((r) => setTimeout(r, 25));
      }
      for (let i = 0; i < 40 && !leaf.view.editor.getValue().includes("clip shot.webp"); i++) {
        await new Promise((r) => setTimeout(r, 25));
      }

      assert.strictEqual(leaf.view.editor.getValue(), "Draft text\n![[clip shot.webp]]\n");
      assert.strictEqual(fs.readFileSync(path.join(tmpDir, "draft.md"), "utf8"), "Draft text\n![[clip shot.webp]]\n");
    } finally {
      obsidian.Modal._onOpenHook = null;
      plugin.onunload();
    }
  });

  test("restoreOriginal (webp -> png) reverses link in open dirty editor while preserving unsaved lines", async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-rst-ed-"));
    tmpDirs.push(tmpDir);

    await fsp.mkdir(path.join(tmpDir, "Assets"), { recursive: true });
    await fsp.mkdir(path.join(tmpDir, ".trash/Assets_Org"), { recursive: true });

    await fsp.writeFile(path.join(tmpDir, "journal.md"), "Old disk version\n![[photo 1.webp]]\n");
    await fsp.writeFile(path.join(tmpDir, "Assets/photo 1.webp"), Buffer.from("COMPRESSED_WEBP"));
    const origPng = Buffer.from("ORIGINAL_PNG_BYTES_123456789012345");
    await fsp.writeFile(path.join(tmpDir, ".trash/Assets_Org/photo 1.png"), origPng);

    const app = obsidian.createMockApp(tmpDir);
    app.vault._refreshFilesFromDisk();

    const journalFile = app.vault.getAbstractFileByPath("journal.md");
    const webpFile = app.vault.getAbstractFileByPath("Assets/photo 1.webp");

    // User typed extra unsaved lines in the live editor before clicking Restore original
    const leaf = app.workspace._openMarkdownLeaf(
      journalFile,
      "Old disk version\n![[photo 1.webp|300]]\nNew unsaved paragraph I just typed!"
    );
    app.metadataCache.resolvedLinks = {};

    const bm = new BackupManager(app, DEFAULT_SETTINGS);
    const res = await bm.restoreOriginal(webpFile);
    assert.strictEqual(res.restored, true);
    assert.strictEqual(res.restoredPath, "Assets/photo 1.png");

    const expectedNote =
      "Old disk version\n![[photo 1.png|300]]\nNew unsaved paragraph I just typed!";
    assert.strictEqual(
      leaf.view.editor.getValue(),
      expectedNote,
      "Live editor must update .webp -> .png while keeping unsaved user lines intact"
    );
    assert.strictEqual(
      fs.readFileSync(path.join(tmpDir, "journal.md"), "utf8"),
      expectedNote,
      "Saved note on disk must contain restored .png link and user lines"
    );
  });
});
