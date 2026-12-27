import { Notice, Plugin, TAbstractFile, TFile, TFolder } from "obsidian";
import { DEFAULT_SETTINGS, formatBytes, getMediaType } from "./constants";
import { BackupManager } from "./managers/backup-manager";
import {
  CompressionManager,
  CompressionQueueHandle,
} from "./managers/compression-manager";
import { HistoryManager } from "./managers/history-manager";
import { MediaScanner } from "./scanners/media-scanner";
import { StonePressSettingTab } from "./settings/settings-tab";
import {
  BatchProgress,
  BatchSummary,
  MediaItem,
  MediaType,
  StonePressSettings,
} from "./types";
import { ProgressModal } from "./ui/modals/progress-modal";
import { RecompressModal } from "./ui/modals/recompress-modal";
import { SelectionModal } from "./ui/modals/selection-modal";

export default class StonePressPlugin extends Plugin {
  settings!: StonePressSettings;
  historyManager!: HistoryManager;

  private statusBarEl: HTMLElement | null = null;
  private statusBarTextEl: HTMLElement | null = null;
  private statusBarProgressEl: HTMLProgressElement | null = null;
  private activeJob: CompressionQueueHandle | null = null;
  private progressModal: ProgressModal | null = null;
  private unloading = false;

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
          }
        }
      })
    );
  }

  onunload(): void {
    this.unloading = true;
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

    return annotated;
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

  private async runCompressionBatch(items: MediaItem[]): Promise<void> {
    if (items.length === 0) return;

    if (this.activeJob) {
      if (!this.activeJob.isCancelling()) {
        const added = this.activeJob.enqueue(items);
        if (added === 0) {
          new Notice("Selected file(s) are already in the compression queue.");
        } else {
          new Notice(
            `Added ${added} ${added === 1 ? "file" : "files"} to compression queue.`
          );
        }
        return;
      }
      await this.activeJob.promise;
    }

    const manager = new CompressionManager(
      this.app,
      this.settings,
      this.historyManager
    );
    const job = manager.startQueue(items, (progress) => {
      this.handleJobProgress(progress);
    });
    this.activeJob = job;

    this.updateStatusBar(job.getProgress(), false);
    this.openProgressModal();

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
      this.showSummaryNotice(summary);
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
      lines.push(`Skipped: ${summary.skipped}`);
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

    new Notice(lines.join("\n"), 10000);
  }
}
