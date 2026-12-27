import {
  App,
  FileSystemAdapter,
  FuzzySuggestModal,
  Notice,
  Plugin,
  TAbstractFile,
  TFile,
  TFolder,
  normalizePath,
} from "obsidian";
import { DEFAULT_SETTINGS, formatBytes, getMediaType } from "./constants";
import { detectFfmpegBinary } from "./engines/ffmpeg-engine";
import { BackupManager, BackupMatch } from "./managers/backup-manager";
import {
  CompressionManager,
  CompressionQueueHandle,
} from "./managers/compression-manager";
import { HistoryManager } from "./managers/history-manager";
import { flushOpenMarkdownEditors } from "./managers/link-sync";
import { MediaScanner } from "./scanners/media-scanner";
import { StonePressSettingTab } from "./settings/settings-tab";
import {
  BatchProgress,
  BatchSummary,
  MediaItem,
  MediaType,
  StonePressSettings,
} from "./types";
import { FfmpegSetupModal } from "./ui/modals/ffmpeg-setup-modal";
import { ProgressModal } from "./ui/modals/progress-modal";
import { RecompressModal } from "./ui/modals/recompress-modal";
import { RestoreConfirmModal } from "./ui/modals/restore-confirm-modal";
import { SelectionModal } from "./ui/modals/selection-modal";

interface RestoreCandidate {
  file: TFile;
  backup: BackupMatch;
}

class RestorePickerModal extends FuzzySuggestModal<RestoreCandidate> {
  constructor(
    app: App,
    private readonly candidates: RestoreCandidate[],
    private readonly onChoose: (candidate: RestoreCandidate) => void
  ) {
    super(app);
    this.setPlaceholder("Select a backed-up media file to restore...");
  }

  getItems(): RestoreCandidate[] {
    return this.candidates;
  }

  getItemText(item: RestoreCandidate): string {
    const extNote =
      item.backup.backupExtension.toLowerCase() !==
      item.file.extension.toLowerCase()
        ? ` -> .${item.backup.backupExtension}`
        : "";
    return `${item.file.path}${extNote} (${formatBytes(item.backup.backupSize)})`;
  }

  onChooseItem(item: RestoreCandidate): void {
    this.onChoose(item);
  }
}

const SUPPRESS_TTL_MS = 5000;
const AUTO_FFMPEG_NOTICE_COOLDOWN_MS = 60000;
const AUTO_PNG_TIP_COOLDOWN_MS = 60000;
const STABILITY_CHECK_MS = 100;
const MAX_STABILITY_RETRIES = 3;

export default class StonePressPlugin extends Plugin {
  settings!: StonePressSettings;
  historyManager!: HistoryManager;

  private statusBarEl: HTMLElement | null = null;
  private statusBarTextEl: HTMLElement | null = null;
  private statusBarProgressEl: HTMLProgressElement | null = null;
  private activeJob: CompressionQueueHandle | null = null;
  private progressModal: ProgressModal | null = null;
  private unloading = false;
  private readonly pendingAutoTimers = new Map<string, number>();
  private readonly suppressedPaths = new Map<string, number>();
  private lastAutoFfmpegNoticeAt = 0;
  private lastAutoPngTipNoticeAt = 0;

  async onload(): Promise<void> {
    this.unloading = false;
    await this.loadSettings();

    this.historyManager = new HistoryManager(
      this.app,
      this.settings,
      this.manifest.id
    );
    await this.historyManager.load();

    this.setupStatusBar();
    this.addSettingTab(new StonePressSettingTab(this.app, this));

    this.addCommand({
      id: "compress-active-note",
      name: "Compress media in active note",
      callback: () => {
        void this.compressActiveNote();
      },
    });

    this.addCommand({
      id: "compress-current-folder",
      name: "Compress media in current folder",
      callback: () => {
        const activeFile = this.app.workspace.getActiveFile();
        const folder = activeFile?.parent ?? this.app.vault.getRoot();
        void this.compressFolder(folder);
      },
    });

    this.addCommand({
      id: "compress-vault",
      name: "Compress media in vault",
      callback: () => {
        void this.compressVault();
      },
    });

    this.addCommand({
      id: "restore-original-media",
      name: "Restore original media file",
      callback: () => {
        void this.restoreActiveOrNoteMedia();
      },
    });

    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, file: TAbstractFile) => {
        if (file instanceof TFolder) {
          menu.addItem((item) => {
            item
              .setTitle("Compress media in folder")
              .setIcon("file-archive")
              .onClick(() => {
                void this.compressFolder(file);
              });
          });
        } else if (file instanceof TFile) {
          const mediaType = getMediaType(file.extension);
          if (mediaType) {
            menu.addItem((item) => {
              item
                .setTitle("Compress media file")
                .setIcon("file-archive")
                .onClick(() => {
                  void this.compressSingleFile(file, mediaType);
                });
            });
            const backupManager = new BackupManager(this.app, this.settings);
            if (backupManager.canRestoreFromBackupSync(file, this.historyManager)) {
              menu.addItem((item) => {
                item
                  .setTitle("Restore original from backup")
                  .setIcon("rotate-ccw")
                  .onClick(() => {
                    void this.restoreSingleFile(file);
                  });
              });
            }
          }
        }
      })
    );

    // Register auto-compress create listener only after initial vault load completes
    this.app.workspace.onLayoutReady(() => {
      if (this.unloading) return;
      this.registerEvent(
        this.app.vault.on("create", (file: TAbstractFile) => {
          this.handleVaultFileCreate(file);
        })
      );
    });
  }

  onunload(): void {
    this.unloading = true;
    for (const timerId of this.pendingAutoTimers.values()) {
      window.clearTimeout(timerId);
    }
    this.pendingAutoTimers.clear();
    this.suppressedPaths.clear();

    if (this.activeJob) {
      this.activeJob.cancel();
      this.activeJob = null;
    }
    if (this.progressModal) {
      this.progressModal.close();
      this.progressModal = null;
    }
    this.hideStatusBar();
  }

  async loadSettings(): Promise<void> {
    const loaded = (await this.loadData()) as Partial<StonePressSettings> | null;
    this.settings = Object.assign({}, DEFAULT_SETTINGS, loaded);
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  private setupStatusBar(): void {
    this.statusBarEl = this.addStatusBarItem();
    this.statusBarEl.addClass(
      "stonepress-status-bar",
      "mod-clickable",
      "is-hidden"
    );
    this.statusBarTextEl = this.statusBarEl.createSpan({
      cls: "stonepress-status-text",
    });
    this.statusBarProgressEl = this.statusBarEl.createEl("progress", {
      cls: "stonepress-status-progress",
    });
    this.statusBarProgressEl.max = 1;
    this.statusBarProgressEl.value = 0;

    this.registerDomEvent(this.statusBarEl, "click", () => {
      if (this.activeJob) {
        this.openProgressModal();
      }
    });
  }

  private updateStatusBar(progress: BatchProgress, cancelling: boolean): void {
    if (
      !this.statusBarEl ||
      !this.statusBarTextEl ||
      !this.statusBarProgressEl
    ) {
      return;
    }

    const safeTotal = Math.max(1, progress.total);
    const pct =
      progress.total > 0
        ? Math.min(100, Math.round((progress.current / progress.total) * 100))
        : 0;

    this.statusBarTextEl.setText(
      cancelling
        ? "StonePress: Cancelling..."
        : `StonePress: ${progress.current}/${progress.total} (${pct}%)`
    );
    this.statusBarProgressEl.max = safeTotal;
    this.statusBarProgressEl.value = Math.min(progress.current, safeTotal);

    const tooltip = [
      cancelling
        ? "Cancelling compression..."
        : `Compressing: ${progress.currentFile || "preparing..."}`,
      `Compressed: ${progress.compressed} · Skipped: ${progress.skipped} · Failed: ${progress.failed}`,
      "Click to open progress window",
    ].join("\n");
    this.statusBarEl.setAttr("aria-label", tooltip);
    this.statusBarEl.setAttr("title", tooltip);
    this.statusBarEl.removeClass("is-hidden");
  }

  private hideStatusBar(): void {
    if (
      !this.statusBarEl ||
      !this.statusBarTextEl ||
      !this.statusBarProgressEl
    ) {
      return;
    }
    this.statusBarEl.addClass("is-hidden");
    this.statusBarTextEl.setText("");
    this.statusBarProgressEl.max = 1;
    this.statusBarProgressEl.value = 0;
    this.statusBarEl.setAttr("aria-label", "");
    this.statusBarEl.setAttr("title", "");
  }

  private openProgressModal(): void {
    if (!this.activeJob || this.progressModal) return;

    const job = this.activeJob;
    const modal = new ProgressModal(
      this.app,
      job.getProgress(),
      () => {
        job.cancel();
        this.updateStatusBar(job.getProgress(), true);
      },
      () => {
        if (this.progressModal === modal) {
          this.progressModal = null;
        }
      },
      job.isCancelling()
    );
    this.progressModal = modal;
    modal.open();
  }

  private handleJobProgress(progress: BatchProgress): void {
    const cancelling = this.activeJob?.isCancelling() ?? false;
    this.progressModal?.update(progress, cancelling);
    this.updateStatusBar(progress, cancelling);
  }

  private async annotateItems(items: MediaItem[]): Promise<MediaItem[]> {
    const backupManager = new BackupManager(this.app, this.settings);
    const annotated: MediaItem[] = [];

    for (const item of items) {
      const lookup = await this.historyManager.lookup(item.file, backupManager);
      annotated.push({
        ...item,
        alreadyCompressed: lookup.alreadyCompressed,
        historyEntry: lookup.entry,
        compressedSource: lookup.source,
        forceRecompress: false,
      });
    }

    await this.historyManager.saveIfDirty();
    return annotated;
  }

  private async isExternallyModified(file: TFile): Promise<boolean> {
    const entry = this.historyManager.getEntry(file.path);
    if (!entry) return false;

    const diskStat = await this.app.vault.adapter.stat(file.path);
    const currentSize = diskStat?.size ?? file.stat.size;
    const currentMtime = diskStat?.mtime ?? file.stat.mtime;

    if (entry.size === currentSize && entry.mtime === currentMtime) {
      return false;
    }

    if (entry.size === currentSize) {
      try {
        const hash = await this.historyManager.computeFileHash(file.path);
        if (hash === entry.hash) {
          return false;
        }
      } catch {
        // Fall through as modified
      }
    }

    return true;
  }

  private suppressPath(filePath: string, durationMs = SUPPRESS_TTL_MS): void {
    this.suppressedPaths.set(normalizePath(filePath), Date.now() + durationMs);
  }

  private isPathSuppressed(filePath: string): boolean {
    const norm = normalizePath(filePath);
    const expiresAt = this.suppressedPaths.get(norm);
    if (expiresAt === undefined) {
      return false;
    }
    if (Date.now() > expiresAt) {
      this.suppressedPaths.delete(norm);
      return false;
    }
    return true;
  }

  private isAutoCompressEnabledForType(type: MediaType): boolean {
    switch (type) {
      case "image":
        return this.settings.autoCompressImages;
      case "video":
        return this.settings.autoCompressVideos;
      case "audio":
        return this.settings.autoCompressAudio;
    }
  }

  private handleVaultFileCreate(file: TAbstractFile): void {
    if (this.unloading || !this.settings.autoCompressOnAdd) {
      return;
    }
    if (!(file instanceof TFile)) {
      return;
    }

    const normPath = normalizePath(file.path);
    if (this.isPathSuppressed(normPath)) {
      return;
    }
    if (this.activeJob?.hasPath(normPath)) {
      return;
    }

    const scanner = new MediaScanner(this.app, this.settings);
    if (scanner.isExcluded(normPath)) {
      return;
    }

    const mediaType = getMediaType(file.extension);
    if (!mediaType || !this.isAutoCompressEnabledForType(mediaType)) {
      return;
    }

    const delayMs = Math.min(
      5000,
      Math.max(300, Math.round(this.settings.autoCompressDelayMs || 1000))
    );
    this.scheduleAutoCompress(normPath, mediaType, delayMs, 0);
  }

  private scheduleAutoCompress(
    filePath: string,
    mediaType: MediaType,
    delayMs: number,
    stabilityRetries: number
  ): void {
    const existingTimer = this.pendingAutoTimers.get(filePath);
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
    }

    const timerId = window.setTimeout(() => {
      this.pendingAutoTimers.delete(filePath);
      void this.processAutoCompressCandidate(
        filePath,
        mediaType,
        stabilityRetries
      );
    }, delayMs);

    this.pendingAutoTimers.set(filePath, timerId);
  }

  private async processAutoCompressCandidate(
    filePath: string,
    mediaType: MediaType,
    stabilityRetries: number
  ): Promise<void> {
    if (this.unloading || !this.settings.autoCompressOnAdd) {
      return;
    }
    if (this.isPathSuppressed(filePath) || this.activeJob?.hasPath(filePath)) {
      return;
    }

    const scanner = new MediaScanner(this.app, this.settings);
    if (scanner.isExcluded(filePath)) {
      return;
    }

    const abstractFile = this.app.vault.getAbstractFileByPath(filePath);
    if (!(abstractFile instanceof TFile)) {
      return;
    }
    if (!this.isAutoCompressEnabledForType(mediaType)) {
      return;
    }

    const adapter = this.app.vault.adapter;
    const stat1 = await adapter.stat(filePath);
    const size1 = stat1?.size ?? abstractFile.stat.size;

    if (size1 <= 0) {
      if (stabilityRetries < MAX_STABILITY_RETRIES && !this.unloading) {
        this.scheduleAutoCompress(
          filePath,
          mediaType,
          Math.min(500, Math.max(200, this.settings.autoCompressDelayMs)),
          stabilityRetries + 1
        );
      }
      return;
    }

    let finalSize = size1;
    if (adapter instanceof FileSystemAdapter) {
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, STABILITY_CHECK_MS);
      });
      if (this.unloading) return;

      const stat2 = await adapter.stat(filePath);
      if (!stat2) return;
      if (stat2.size !== size1) {
        if (stabilityRetries < MAX_STABILITY_RETRIES) {
          this.scheduleAutoCompress(
            filePath,
            mediaType,
            Math.min(500, Math.max(200, this.settings.autoCompressDelayMs)),
            stabilityRetries + 1
          );
        }
        return;
      }
      finalSize = stat2.size;
    }

    const backupManager = new BackupManager(this.app, this.settings);
    const lookup = await this.historyManager.lookup(abstractFile, backupManager);
    await this.historyManager.saveIfDirty();
    if (lookup.alreadyCompressed) {
      return;
    }

    const item: MediaItem = {
      file: abstractFile,
      type: mediaType,
      size: finalSize,
      alreadyCompressed: false,
      forceRecompress: false,
    };

    await this.runCompressionBatch([item], { silent: true });
  }

  private async executeRestore(
    file: TFile,
    backupManager: BackupManager
  ): Promise<void> {
    try {
      const res = await backupManager.restoreOriginal(
        file,
        this.historyManager,
        (writtenPath) => this.suppressPath(writtenPath)
      );
      if (!res.restored) {
        new Notice(res.reason ?? "No backup found for this file.");
        return;
      }

      const sizeText =
        res.restoredBytes !== undefined
          ? ` (${formatBytes(res.restoredBytes)})`
          : "";
      const fromText = res.backupPath ? ` from ${res.backupPath}` : "";
      new Notice(
        `Restored original: ${res.restoredPath ?? file.path}${fromText}${sizeText}`
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      new Notice(`Failed to restore original: ${message}`, 8000);
    }
  }

  private async restoreSingleFile(file: TFile): Promise<void> {
    const backupManager = new BackupManager(this.app, this.settings);
    const backup = await backupManager.findBackupForFile(file);

    if (!backup) {
      new Notice("No backup found for this file.");
      return;
    }

    if (
      !(await backupManager.canRestoreFromBackup(file, this.historyManager))
    ) {
      new Notice("This file already matches its original backup.");
      return;
    }

    const hasHistoryEntry = Boolean(this.historyManager.getEntry(file.path));
    const modified = hasHistoryEntry
      ? await this.isExternallyModified(file)
      : false;

    if (modified) {
      new RestoreConfirmModal(
        this.app,
        file,
        backup,
        (shouldRestore) => {
          if (shouldRestore) {
            void this.executeRestore(file, backupManager);
          }
        },
        "modified"
      ).open();
      return;
    }

    if (!hasHistoryEntry || backup.isLegacyLocation) {
      new RestoreConfirmModal(
        this.app,
        file,
        backup,
        (shouldRestore) => {
          if (shouldRestore) {
            void this.executeRestore(file, backupManager);
          }
        },
        "legacy"
      ).open();
      return;
    }

    await this.executeRestore(file, backupManager);
  }

  private async restoreActiveOrNoteMedia(): Promise<void> {
    const activeFile = this.app.workspace.getActiveFile();
    if (!activeFile) {
      new Notice("No active file found.");
      return;
    }

    if (getMediaType(activeFile.extension)) {
      await this.restoreSingleFile(activeFile);
      return;
    }

    const scanner = new MediaScanner(this.app, this.settings);
    const items = await scanner.scanNote(activeFile);
    if (items.length === 0) {
      new Notice("No supported media files found in this note.");
      return;
    }

    const backupManager = new BackupManager(this.app, this.settings);
    const candidates: RestoreCandidate[] = [];
    for (const item of items) {
      if (
        !(await backupManager.canRestoreFromBackup(
          item.file,
          this.historyManager
        ))
      ) {
        continue;
      }
      const backup = await backupManager.findBackupForFile(item.file);
      if (backup) {
        candidates.push({ file: item.file, backup });
      }
    }

    if (candidates.length === 0) {
      new Notice("No restorable media backups found in this note.");
      return;
    }

    new RestorePickerModal(this.app, candidates, (chosen) => {
      void this.restoreSingleFile(chosen.file);
    }).open();
  }

  private async compressSingleFile(
    file: TFile,
    mediaType: MediaType
  ): Promise<void> {
    const [annotated] = await this.annotateItems([
      {
        file,
        type: mediaType,
        size: file.stat.size,
      },
    ]);

    if (!annotated) return;

    if (!annotated.alreadyCompressed) {
      await this.runCompressionBatch([annotated]);
      return;
    }

    new RecompressModal(this.app, annotated, (shouldRecompress) => {
      if (shouldRecompress) {
        void this.runCompressionBatch([
          { ...annotated, forceRecompress: true },
        ]);
      }
    }).open();
  }

  private async compressActiveNote(): Promise<void> {
    const activeFile = this.app.workspace.getActiveFile();
    if (!activeFile) {
      new Notice("No active note found.");
      return;
    }

    await flushOpenMarkdownEditors(this.app);

    const scanner = new MediaScanner(this.app, this.settings);
    const items = await scanner.scanNote(activeFile);

    if (items.length === 0) {
      new Notice("No supported media files found in this note.");
      return;
    }

    const annotated = await this.annotateItems(items);
    this.openSelectionModal(`Select media in ${activeFile.basename}`, annotated);
  }

  private async compressFolder(folder: TFolder): Promise<void> {
    const scanner = new MediaScanner(this.app, this.settings);
    const items = scanner.scanFolder(folder);

    if (items.length === 0) {
      new Notice("No supported media files found in this folder.");
      return;
    }

    const annotated = await this.annotateItems(items);
    const label = folder.isRoot() ? "vault root" : folder.name;
    this.openSelectionModal(`Select media in ${label}`, annotated);
  }

  private async compressVault(): Promise<void> {
    const scanner = new MediaScanner(this.app, this.settings);
    const items = scanner.scanVault();

    if (items.length === 0) {
      new Notice("No supported media files found in the vault.");
      return;
    }

    const annotated = await this.annotateItems(items);
    this.openSelectionModal("Select media in vault", annotated);
  }

  private openSelectionModal(title: string, items: MediaItem[]): void {
    new SelectionModal(this.app, title, items, (selected) => {
      if (selected.length > 0) {
        void this.runCompressionBatch(selected);
      }
    }).open();
  }

  private requiresFfmpeg(items: MediaItem[]): boolean {
    return items.some(
      (item) =>
        item.type === "video" ||
        item.type === "audio" ||
        (item.type === "image" && this.settings.imageEngine === "ffmpeg")
    );
  }

  private async runCompressionBatch(
    items: MediaItem[],
    options?: { silent?: boolean }
  ): Promise<void> {
    if (items.length === 0) return;
    const silent = Boolean(options?.silent);

    if (this.requiresFfmpeg(items)) {
      const binary = await detectFfmpegBinary(this.settings.ffmpegPath);
      if (!binary) {
        if (silent) {
          const now = Date.now();
          if (now - this.lastAutoFfmpegNoticeAt > AUTO_FFMPEG_NOTICE_COOLDOWN_MS) {
            this.lastAutoFfmpegNoticeAt = now;
            new Notice(
              "StonePress: FFmpeg not found — skipped auto-compressing video/audio. Open settings to install FFmpeg.",
              6000
            );
          }
          return;
        }
        new FfmpegSetupModal(
          this.app,
          () => this.settings.ffmpegPath,
          () => {
            void this.runCompressionBatch(items);
          }
        ).open();
        return;
      }
    }

    if (this.activeJob) {
      if (!this.activeJob.isCancelling()) {
        const added = this.activeJob.enqueue(items);
        if (!silent) {
          if (added === 0) {
            new Notice("Selected file(s) are already in the compression queue.");
          } else {
            new Notice(
              `Added ${added} ${added === 1 ? "file" : "files"} to compression queue.`
            );
          }
        }
        return;
      }
      await this.activeJob.promise;
    }

    const manager = new CompressionManager(
      this.app,
      this.settings,
      this.historyManager,
      (writtenPath) => this.suppressPath(writtenPath)
    );
    const job = manager.startQueue(items, (progress) => {
      this.handleJobProgress(progress);
    });
    this.activeJob = job;

    this.updateStatusBar(job.getProgress(), false);
    if (!silent) {
      this.openProgressModal();
    }

    let summary: BatchSummary;
    try {
      summary = await job.promise;
    } finally {
      if (this.activeJob === job) {
        this.activeJob = null;
      }
      if (this.progressModal) {
        this.progressModal.close();
        this.progressModal = null;
      }
      this.hideStatusBar();
    }

    if (!this.unloading) {
      if (!silent) {
        this.showSummaryNotice(summary);
      } else if (summary.failed > 0) {
        this.showSummaryNotice(summary);
      } else if (
        summary.compressed === 0 &&
        (summary.skippedPngNotSmaller ?? 0) > 0 &&
        !this.settings.convertImagesToWebp
      ) {
        const now = Date.now();
        if (now - this.lastAutoPngTipNoticeAt > AUTO_PNG_TIP_COOLDOWN_MS) {
          this.lastAutoPngTipNoticeAt = now;
          new Notice(
            'StonePress: Skipped PNG (not smaller). Tip: Enable "Convert JPG and PNG to WebP".',
            7000
          );
        }
      } else if (
        this.settings.autoCompressShowNotice &&
        summary.compressed > 0
      ) {
        this.showSummaryNotice(summary);
      }
    }
  }

  private showSummaryNotice(summary: BatchSummary): void {
    const lines: string[] = [];
    lines.push(
      summary.cancelled ? "Compression cancelled." : "Compression complete."
    );
    lines.push(`Compressed: ${summary.compressed} file(s)`);

    if (summary.compressed > 0) {
      const saved = Math.max(
        0,
        summary.totalOriginalBytes - summary.totalNewBytes
      );
      lines.push(
        `Saved: ${formatBytes(saved)} (${formatBytes(summary.totalOriginalBytes)} -> ${formatBytes(summary.totalNewBytes)})`
      );
    }

    if (summary.skipped > 0) {
      const entries = Object.entries(summary.skipReasons ?? {}).filter(
        ([, count]) => count > 0
      );
      if (entries.length === 1) {
        lines.push(`Skipped: ${summary.skipped} (${entries[0][0]})`);
      } else if (entries.length > 1) {
        const detail = entries
          .map(([reason, count]) => `${count} ${reason}`)
          .join(", ");
        lines.push(`Skipped: ${summary.skipped} (${detail})`);
      } else {
        lines.push(`Skipped: ${summary.skipped}`);
      }
    }
    if (summary.failed > 0) {
      lines.push(`Failed: ${summary.failed}`);
      const firstError = summary.errors[0];
      if (firstError) {
        lines.push(`First error: ${firstError}`);
      }
    }
    if (summary.backupFolders.length > 0) {
      lines.push(`Backup: ${summary.backupFolders.join(", ")}`);
    }
    if (
      (summary.skippedPngNotSmaller ?? 0) > 0 &&
      !this.settings.convertImagesToWebp
    ) {
      lines.push('Tip: Enable "Convert JPG and PNG to WebP".');
    }

    new Notice(lines.join("\n"), 10000);
  }
}
