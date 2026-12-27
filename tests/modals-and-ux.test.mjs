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
  SelectionModal,
  RecompressModal,
  ProgressModal,
  CompressionManager,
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

describe("SelectionModal, RecompressModal, ProgressModal & Status Bar UX", () => {
  test("SelectionModal preserves cross-type selections when switching filter pills", async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-sel-"));
    tmpDirs.push(tmpDir);
    const app = obsidian.createMockApp(tmpDir);

    const mkItem = (p, type, alreadyCompressed = false) => ({
      file: new obsidian.TFile(app.vault, p, { ctime: 1, mtime: 1, size: 1000 }),
      type,
      size: 1000,
      alreadyCompressed,
    });

    const items = [
      mkItem("a.jpg", "image", false),
      mkItem("b.mp4", "video", false),
      mkItem("c.m4a", "audio", false),
    ];

    let confirmed = null;
    const modal = new SelectionModal(app, "Filter test", items, (sel) => {
      confirmed = sel;
    });
    modal.open();

    // Uncheck a.jpg while on All
    const firstRowCb = modal.contentEl.findAll((e) => e.hasClass("stonepress-file-checkbox"))[0];
    firstRowCb.setChecked(false);

    // Switch to Images, then Videos, then back to All -> selections in video & audio must stay intact, a.jpg stays unchecked!
    const imgBtn = modal.contentEl.findOne((e) => e.hasClass("stonepress-filter-btn") && e.textContent.startsWith("Images"));
    const vidBtn = modal.contentEl.findOne((e) => e.hasClass("stonepress-filter-btn") && e.textContent.startsWith("Videos"));
    const allBtn = modal.contentEl.findOne((e) => e.hasClass("stonepress-filter-btn") && e.textContent.startsWith("All"));

    imgBtn.click();
    assert.strictEqual(modal.contentEl.findAll((e) => e.hasClass("stonepress-file-row")).length, 1);
    const cta = modal.contentEl.findOne((e) => e.tagName === "BUTTON" && e.hasClass("mod-cta"));
    assert.strictEqual(cta.textContent, "Compress selected (2)", "Switching to Images must keep Videos & Audio selected");

    vidBtn.click();
    assert.strictEqual(cta.textContent, "Compress selected (2)", "Switching to Videos must preserve Audio selection");

    allBtn.click();
    cta.click();
    assert.deepStrictEqual(
      confirmed.map((i) => i.file.path),
      ["b.mp4", "c.m4a"]
    );
  });

  test("SelectionModal Enter key behavior & RecompressModal Skip focus safety", async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-ent-"));
    tmpDirs.push(tmpDir);
    const app = obsidian.createMockApp(tmpDir);

    const mkItem = (p, type, alreadyCompressed = false) => ({
      file: new obsidian.TFile(app.vault, p, { ctime: 1, mtime: 1, size: 1000 }),
      type,
      size: 1000,
      alreadyCompressed,
    });

    // Immediate Enter confirms when items selected
    let confirmed = null;
    globalThis.activeDocument.activeElement = null;
    const m1 = new SelectionModal(app, "Enter", [mkItem("1.jpg", "image")], (sel) => { confirmed = sel; });
    m1.open();
    const cta1 = m1.contentEl.findOne((e) => e.tagName === "BUTTON" && e.hasClass("mod-cta"));
    assert.strictEqual(globalThis.activeDocument.activeElement, cta1);
    m1.scope._trigger("Enter");
    assert.strictEqual(confirmed.length, 1);

    // Focused on Cancel -> defers Enter
    confirmed = null;
    const m2 = new SelectionModal(app, "Cancel", [mkItem("1.jpg", "image")], (sel) => { confirmed = sel; });
    m2.open();
    const cancelBtn = m2.contentEl.findOne((e) => e.tagName === "BUTTON" && e.textContent === "Cancel");
    cancelBtn.focus();
    const r2 = m2.scope._trigger("Enter");
    assert.strictEqual(r2.result, true);
    assert.strictEqual(m2.isOpen, true);
    m2.close();

    // 0 selected (all compressed) -> Enter blocked
    confirmed = null;
    const allComp = [mkItem("old.m4a", "audio", true)];
    const m3 = new SelectionModal(app, "All comp", allComp, (sel) => { confirmed = sel; });
    m3.open();
    m3.scope._trigger("Enter");
    assert.strictEqual(m3.isOpen, true);
    m3.close();

    // RecompressModal keeps Skip focused
    globalThis.activeDocument.activeElement = null;
    const rm = new RecompressModal(app, allComp[0], () => {});
    rm.open();
    const skipBtn = rm.contentEl.findOne((e) => e.tagName === "BUTTON" && e.textContent === "Skip");
    assert.strictEqual(globalThis.activeDocument.activeElement, skipBtn);
    rm.close();
  });

  test("ProgressModal minimizes to Status Bar without aborting and re-opens synced", async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stonepress-prg-"));
    tmpDirs.push(tmpDir);
    const app = obsidian.createMockApp(tmpDir);

    const plugin = new StonePressPlugin(app, { id: "stonepress" });
    plugin._data = { ...DEFAULT_SETTINGS, imageEngine: "canvas" };
    await plugin.onload();

    const statusBar = plugin._statusBarItems[0];
    assert(statusBar.hasClass("is-hidden"));

    const origCompress = CompressionManager.prototype.compressItem;
    let releaseStep = null;
    let stepStartedResolve;
    const stepStarted = new Promise((r) => { stepStartedResolve = r; });

    CompressionManager.prototype.compressItem = async function (item, signal) {
      if (stepStartedResolve) { stepStartedResolve(); stepStartedResolve = null; }
      await new Promise((resolve) => {
        if (signal?.aborted) return resolve();
        const onAbort = () => resolve();
        signal?.addEventListener("abort", onAbort, { once: true });
        releaseStep = () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        };
      });
      return { file: item.file, status: signal?.aborted ? "skipped" : "compressed", originalBytes: 100, newBytes: 50 };
    };

    const opened = [];
    obsidian.Modal._onOpenHook = (m) => opened.push(m);
    try {
      const mkImg = (p) => ({
        file: new obsidian.TFile(app.vault, p, { ctime: 1, mtime: 1, size: 100 }),
        type: "image",
        size: 100,
      });

      const runPromise = plugin.runCompressionBatch([mkImg("1.jpg"), mkImg("2.jpg")]);
      await stepStarted;
      assert(opened[0] instanceof ProgressModal);

      // Minimize -> keeps running
      const minBtn = opened[0].contentEl.findOne((e) => e.tagName === "BUTTON" && e.textContent === "Minimize");
      minBtn.click();
      assert.strictEqual(opened[0].isOpen, false);
      assert.strictEqual(plugin.activeJob.isCancelling(), false);
      assert(!statusBar.hasClass("is-hidden"));

      // Advance to item 2 and re-open via Status Bar
      releaseStep();
      await new Promise((r) => setTimeout(r, 15));
      statusBar.click();
      assert.strictEqual(opened.length, 2);
      const statusText = opened[1].contentEl.findOne((e) => e.hasClass("stonepress-progress-status")).textContent;
      assert(statusText.includes("2 of 2: 2.jpg"));

      // Cancel aborts & cleans up
      const cancelBtn = opened[1].contentEl.findOne((e) => e.tagName === "BUTTON" && e.textContent === "Cancel");
      cancelBtn.click();
      await runPromise;
      assert(statusBar.hasClass("is-hidden"));
    } finally {
      CompressionManager.prototype.compressItem = origCompress;
      obsidian.Modal._onOpenHook = null;
    }
  });
});
