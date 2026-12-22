import { Notice, Plugin, TAbstractFile, TFile, TFolder } from "obsidian";
import { DEFAULT_SETTINGS, formatBytes, getMediaType } from "./constants";
import { CompressionManager } from "./managers/compression-manager";
import { MediaScanner } from "./scanners/media-scanner";
import { StonePressSettingTab } from "./settings/settings-tab";
import { BatchSummary, MediaItem, StonePressSettings } from "./types";
import { ProgressModal } from "./ui/modals/progress-modal";
import { SelectionModal } from "./ui/modals/selection-modal";

export default class StonePressPlugin extends Plugin {
  settings!: StonePressSettings;

  async onload(): Promise<void> {
    await this.loadSettings();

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
        this.compressFolder(folder);
      },
    });

    this.addCommand({
      id: "compress-vault",
      name: "Compress media in vault",
      callback: () => {
        this.compressVault();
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
                this.compressFolder(file);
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
                  const mediaItem: MediaItem = {
                    file,
                    type: mediaType,
                    size: file.stat.size,
                  };
                  void this.runCompressionBatch([mediaItem]);
                });
            });
          }
        }
      })
    );
  }

  async loadSettings(): Promise<void> {
    const loaded = (await this.loadData()) as Partial<StonePressSettings> | null;
    this.settings = Object.assign({}, DEFAULT_SETTINGS, loaded);
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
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

    this.openSelectionModal(`Select media in ${activeFile.basename}`, items);
  }

  private compressFolder(folder: TFolder): void {
    const scanner = new MediaScanner(this.app, this.settings);
    const items = scanner.scanFolder(folder);

    if (items.length === 0) {
      new Notice("No supported media files found in this folder.");
      return;
    }

    const label = folder.isRoot() ? "vault root" : folder.name;
    this.openSelectionModal(`Select media in ${label}`, items);
  }

  private compressVault(): void {
    const scanner = new MediaScanner(this.app, this.settings);
    const items = scanner.scanVault();

    if (items.length === 0) {
      new Notice("No supported media files found in the vault.");
      return;
    }

    this.openSelectionModal("Select media in vault", items);
  }

  private openSelectionModal(title: string, items: MediaItem[]): void {
    new SelectionModal(this.app, title, items, (selected) => {
      if (selected.length > 0) {
        void this.runCompressionBatch(selected);
      }
    }).open();
  }

  private async runCompressionBatch(items: MediaItem[]): Promise<void> {
    const controller = new AbortController();
    const progressModal = new ProgressModal(this.app, items.length, () => {
      controller.abort();
    });
    progressModal.open();

    const manager = new CompressionManager(this.app, this.settings);
    let summary: BatchSummary;
    try {
      summary = await manager.compressBatch(
        items,
        (progress) => progressModal.update(progress),
        controller.signal
      );
    } finally {
      progressModal.close();
    }

    this.showSummaryNotice(summary);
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
