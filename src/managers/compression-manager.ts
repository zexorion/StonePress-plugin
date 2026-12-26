import * as fs from "fs/promises";
import { App, FileSystemAdapter, TFile, normalizePath } from "obsidian";
import { compressImageWithCanvas } from "../engines/canvas-engine";
import { compressWithFfmpeg } from "../engines/ffmpeg-engine";

interface NodeFsCopy {
  copyFile(src: string, dest: string): Promise<void>;
}

const nodeFs = fs as unknown as NodeFsCopy;
import {
  BatchProgress,
  BatchSummary,
  CompressionResult,
  MediaItem,
  StonePressSettings,
} from "../types";
import { BackupManager } from "./backup-manager";

export class CompressionManager {
  private readonly backupManager: BackupManager;

  constructor(
    private readonly app: App,
    private readonly settings: StonePressSettings
  ) {
    this.backupManager = new BackupManager(app, settings);
  }

  private getDiskPath(file: TFile): string {
    const adapter = this.app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) {
      throw new Error("Local filesystem access is required for FFmpeg.");
    }
    return adapter.getFullPath(file.path);
  }

  private buildUniqueRenamedPath(file: TFile, newExt: string): string {
    const dir = file.parent?.path && file.parent.path !== "/" ? file.parent.path : "";
    const base = file.basename;
    let candidate = normalizePath(dir ? `${dir}/${base}.${newExt}` : `${base}.${newExt}`);
    let counter = 1;

    while (this.app.vault.getAbstractFileByPath(candidate)) {
      candidate = normalizePath(
        dir ? `${dir}/${base}-${counter}.${newExt}` : `${base}-${counter}.${newExt}`
      );
      counter++;
    }
    return candidate;
  }

  async compressItem(
    item: MediaItem,
    signal?: AbortSignal
  ): Promise<CompressionResult> {
    const { file, type } = item;
    const originalSize = file.stat.size;

    if (signal?.aborted) {
      return {
        file,
        status: "skipped",
        originalBytes: originalSize,
        newBytes: originalSize,
        reason: "Cancelled",
      };
    }

    if (type === "audio" && file.extension.toLowerCase() === "wav" && !this.settings.convertWavToMp3) {
      return {
        file,
        status: "skipped",
        originalBytes: originalSize,
        newBytes: originalSize,
        reason: "WAV conversion disabled",
      };
    }

    const alreadyDone = await this.backupManager.shouldSkipAlreadyCompressed(file);
    if (alreadyDone) {
      return {
        file,
        status: "skipped",
        originalBytes: originalSize,
        newBytes: originalSize,
        reason: "Already compressed",
      };
    }

    try {
      const useCanvas = type === "image" && this.settings.imageEngine === "canvas";

      if (useCanvas) {
        const originalBytes = await this.app.vault.readBinary(file);
        const output = await compressImageWithCanvas(
          originalBytes,
          file.extension,
          this.settings
        );

        if (this.settings.skipIfLarger && output.data.byteLength >= originalBytes.byteLength) {
          return {
            file,
            status: "skipped",
            originalBytes: originalBytes.byteLength,
            newBytes: originalBytes.byteLength,
            reason: "Compressed file is not smaller",
          };
        }

        const backupFolderLabel = await this.backupManager.backupOriginal(
          file,
          originalBytes
        );

        await this.app.vault.modifyBinary(file, output.data);

        let newPath: string | undefined;
        if (output.targetExtension.toLowerCase() !== file.extension.toLowerCase()) {
          newPath = this.buildUniqueRenamedPath(file, output.targetExtension);
          await this.app.fileManager.renameFile(file, newPath);
        }

        return {
          file,
          status: "compressed",
          originalBytes: originalBytes.byteLength,
          newBytes: output.data.byteLength,
          backupFolderLabel,
          newPath,
        };
      }

      const inputDiskPath = this.getDiskPath(file);
      const output = await compressWithFfmpeg(
        inputDiskPath,
        file.extension,
        type,
        this.settings,
        signal
      );

      try {
        if (this.settings.skipIfLarger && output.sizeBytes >= originalSize) {
          return {
            file,
            status: "skipped",
            originalBytes: originalSize,
            newBytes: originalSize,
            reason: "Compressed file is not smaller",
          };
        }

        const backupFolderLabel = await this.backupManager.backupOriginalFromDisk(
          file,
          inputDiskPath
        );

        await nodeFs.copyFile(output.outputPath, inputDiskPath);

        let newPath: string | undefined;
        if (output.targetExtension.toLowerCase() !== file.extension.toLowerCase()) {
          newPath = this.buildUniqueRenamedPath(file, output.targetExtension);
          await this.app.fileManager.renameFile(file, newPath);
        }

        return {
          file,
          status: "compressed",
          originalBytes: originalSize,
          newBytes: output.sizeBytes,
          backupFolderLabel,
          newPath,
        };
      } finally {
        await output.cleanup();
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === "Cancelled" || signal?.aborted) {
        return {
          file,
          status: "skipped",
          originalBytes: originalSize,
          newBytes: originalSize,
          reason: "Cancelled",
        };
      }
      return {
        file,
        status: "failed",
        originalBytes: originalSize,
        newBytes: originalSize,
        reason: message,
      };
    }
  }

  async compressBatch(
    items: MediaItem[],
    onProgress?: (progress: BatchProgress) => void,
    signal?: AbortSignal
  ): Promise<BatchSummary> {
    let compressed = 0;
    let skipped = 0;
    let failed = 0;
    let totalOriginalBytes = 0;
    let totalNewBytes = 0;
    const backupFolders = new Set<string>();
    const errors: string[] = [];

    for (let i = 0; i < items.length; i++) {
      if (signal?.aborted) {
        break;
      }

      const item = items[i];
      onProgress?.({
        current: i + 1,
        total: items.length,
        currentFile: item.file.name,
        compressed,
        skipped,
        failed,
      });

      const res = await this.compressItem(item, signal);

      if (res.status === "compressed") {
        compressed++;
        totalOriginalBytes += res.originalBytes;
        totalNewBytes += res.newBytes;
        if (res.backupFolderLabel) {
          backupFolders.add(res.backupFolderLabel);
        }
      } else if (res.status === "skipped") {
        skipped++;
      } else {
        failed++;
        errors.push(`${item.file.name}: ${res.reason ?? "Unknown error"}`);
      }
    }

    return {
      compressed,
      skipped,
      failed,
      cancelled: Boolean(signal?.aborted),
      totalOriginalBytes,
      totalNewBytes,
      backupFolders: Array.from(backupFolders),
      errors,
    };
  }
}
