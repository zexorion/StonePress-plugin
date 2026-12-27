import * as crypto from "crypto";
import * as fsSync from "fs";
import * as fs from "fs/promises";
import * as path from "path";
import { App, FileSystemAdapter, TFile, normalizePath } from "obsidian";
import { StonePressSettings } from "../types";
import type { HistoryManager } from "./history-manager";

interface NodeFsSyncExists {
  existsSync(filePath: string): boolean;
}

interface NodeFsOps {
  copyFile(src: string, dest: string): Promise<void>;
  rename(oldPath: string, newPath: string): Promise<void>;
  rm(targetPath: string, options: { force: boolean }): Promise<void>;
}

interface NodePathOps {
  dirname(p: string): string;
  basename(p: string): string;
  join(...paths: string[]): string;
}

interface NodeHash {
  update(data: string): NodeHash;
  digest(encoding: "hex"): string;
}

interface NodeCrypto {
  createHash(algorithm: "sha256"): NodeHash;
}

const nodeFsSync = fsSync as unknown as NodeFsSyncExists;
const nodeFs = fs as unknown as NodeFsOps;
const nodePath = path as unknown as NodePathOps;
const nodeCrypto = crypto as unknown as NodeCrypto;

const MAX_PLAIN_LABEL_LENGTH = 100;

export interface BackupCandidate {
  backupPath: string;
  folderLabel: string;
  backupExtension: string;
  backupName: string;
  isLegacyLocation: boolean;
}

export interface BackupMatch extends BackupCandidate {
  backupSize: number;
}

export interface RestoreResult {
  restored: boolean;
  restoredPath?: string;
  backupPath?: string;
  backupName?: string;
  restoredBytes?: number;
  renamedFrom?: string;
  reason?: string;
}

export async function atomicReplaceDiskFile(
  sourceDiskPath: string,
  targetDiskPath: string
): Promise<void> {
  const dir = nodePath.dirname(targetDiskPath);
  const base = nodePath.basename(targetDiskPath);
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const siblingTmpPath = nodePath.join(dir, `.${base}.stonepress-tmp-${suffix}`);

  try {
    await nodeFs.copyFile(sourceDiskPath, siblingTmpPath);
    await nodeFs.rename(siblingTmpPath, targetDiskPath);
  } catch (err) {
    await nodeFs.rm(siblingTmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

export function buildBackupFolderLabel(parentPath: string): string {
  const clean = normalizePath(parentPath);
  if (!clean || clean === "/") {
    return "Root_Org";
  }

  const segments = clean.split("/").filter((s) => s.length > 0);
  if (segments.length === 0) {
    return "Root_Org";
  }

  const joined = segments.join("__");
  const hasAmbiguousSeparator = segments.some((s) => s.includes("__"));

  if (!hasAmbiguousSeparator && joined.length <= MAX_PLAIN_LABEL_LENGTH) {
    return `${joined}_Org`;
  }

  const shortHash = nodeCrypto
    .createHash("sha256")
    .update(clean)
    .digest("hex")
    .slice(0, 8);
  const prefix =
    joined.length > MAX_PLAIN_LABEL_LENGTH ? joined.slice(0, 80) : joined;
  return `${prefix}__${shortHash}_Org`;
}

export class BackupManager {
  constructor(
    private readonly app: App,
    private readonly settings: StonePressSettings
  ) {}

  getBackupRoot(): string {
    return normalizePath(this.settings.backupFolder.trim() || ".trash");
  }

  getBackupFolderLabel(file: TFile): string {
    const parentPath = file.parent?.path ?? "";
    return buildBackupFolderLabel(parentPath);
  }

  getLegacyBackupFolderLabel(file: TFile): string {
    const parentName = file.parent?.name;
    if (!parentName || parentName === "/" || parentName === "") {
      return "Root_Org";
    }
    return `${parentName}_Org`;
  }

  getBackupFilePath(file: TFile): string {
    const root = this.getBackupRoot();
    const label = this.getBackupFolderLabel(file);
    return normalizePath(`${root}/${label}/${file.name}`);
  }

  /**
   * Returns backup candidates in fixed priority order:
   * 1. Collision-safe folder label before legacy `<Parent>_Org` label.
   * 2. Exact filename first, then pre-conversion originals (`.wav` for `.mp3`; `.png` > `.jpg` > `.jpeg` for `.webp`).
   */
  getBackupCandidatePaths(file: TFile): BackupCandidate[] {
    const root = this.getBackupRoot();
    const primaryLabel = this.getBackupFolderLabel(file);
    const legacyLabel = this.getLegacyBackupFolderLabel(file);

    const labels: Array<{ label: string; isLegacyLocation: boolean }> = [
      { label: primaryLabel, isLegacyLocation: false },
    ];
    if (legacyLabel !== primaryLabel) {
      labels.push({ label: legacyLabel, isLegacyLocation: true });
    }

    const ext = file.extension.toLowerCase();
    const names: Array<{ name: string; ext: string }> = [
      { name: file.name, ext },
    ];
    if (ext === "mp3") {
      names.push({ name: `${file.basename}.wav`, ext: "wav" });
    } else if (ext === "webp") {
      names.push(
        { name: `${file.basename}.png`, ext: "png" },
        { name: `${file.basename}.jpg`, ext: "jpg" },
        { name: `${file.basename}.jpeg`, ext: "jpeg" }
      );
    }

    const candidates: BackupCandidate[] = [];
    for (const { label, isLegacyLocation } of labels) {
      for (const item of names) {
        candidates.push({
          backupPath: normalizePath(`${root}/${label}/${item.name}`),
          folderLabel: label,
          backupExtension: item.ext,
          backupName: item.name,
          isLegacyLocation,
        });
      }
    }
    return candidates;
  }

  hasBackupSync(file: TFile): boolean {
    const adapter = this.app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) {
      return false;
    }
    for (const candidate of this.getBackupCandidatePaths(file)) {
      const diskPath = adapter.getFullPath(candidate.backupPath);
      if (nodeFsSync.existsSync(diskPath)) {
        return true;
      }
    }
    return false;
  }

  async findBackupForFile(file: TFile): Promise<BackupMatch | null> {
    const adapter = this.app.vault.adapter;
    for (const candidate of this.getBackupCandidatePaths(file)) {
      if (!(await adapter.exists(candidate.backupPath))) {
        continue;
      }
      const stat = await adapter.stat(candidate.backupPath);
      if (!stat) {
        continue;
      }
      return {
        ...candidate,
        backupSize: stat.size,
      };
    }
    return null;
  }

  async shouldSkipAlreadyCompressed(file: TFile): Promise<boolean> {
    if (!this.settings.enableBackup || !this.settings.skipIfAlreadyBackedUp) {
      return false;
    }

    const match = await this.findBackupForFile(file);
    if (!match) return false;

    return file.stat.size <= match.backupSize;
  }

  async backupOriginal(
    file: TFile,
    originalBytes: ArrayBuffer
  ): Promise<string | undefined> {
    if (!this.settings.enableBackup) {
      return undefined;
    }

    const root = this.getBackupRoot();
    const label = this.getBackupFolderLabel(file);
    const dirPath = normalizePath(`${root}/${label}`);
    const backupPath = normalizePath(`${dirPath}/${file.name}`);

    const adapter = this.app.vault.adapter;
    if (await adapter.exists(backupPath)) {
      return label;
    }

    if (!(await adapter.exists(root))) {
      await adapter.mkdir(root);
    }
    if (!(await adapter.exists(dirPath))) {
      await adapter.mkdir(dirPath);
    }

    await adapter.writeBinary(backupPath, originalBytes);
    return label;
  }

  async backupOriginalFromDisk(
    file: TFile,
    sourceDiskPath: string
  ): Promise<string | undefined> {
    if (!this.settings.enableBackup) {
      return undefined;
    }

    const adapter = this.app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) {
      throw new Error("Local filesystem access is required for disk backup.");
    }

    const root = this.getBackupRoot();
    const label = this.getBackupFolderLabel(file);
    const dirPath = normalizePath(`${root}/${label}`);
    const backupPath = normalizePath(`${dirPath}/${file.name}`);

    if (await adapter.exists(backupPath)) {
      return label;
    }

    if (!(await adapter.exists(root))) {
      await adapter.mkdir(root);
    }
    if (!(await adapter.exists(dirPath))) {
      await adapter.mkdir(dirPath);
    }

    const backupDiskPath = adapter.getFullPath(backupPath);
    await nodeFs.copyFile(sourceDiskPath, backupDiskPath);
    return label;
  }

  private buildUniqueRestoredPath(file: TFile, targetExt: string): string {
    const dir =
      file.parent?.path && file.parent.path !== "/" ? file.parent.path : "";
    const base = file.basename;
    let candidate = normalizePath(
      dir ? `${dir}/${base}.${targetExt}` : `${base}.${targetExt}`
    );
    let counter = 1;

    while (this.app.vault.getAbstractFileByPath(candidate)) {
      candidate = normalizePath(
        dir
          ? `${dir}/${base}-${counter}.${targetExt}`
          : `${base}-${counter}.${targetExt}`
      );
      counter++;
    }
    return candidate;
  }

  async restoreOriginal(
    file: TFile,
    historyManager?: HistoryManager,
    onInternalPathWrite?: (filePath: string) => void
  ): Promise<RestoreResult> {
    const match = await this.findBackupForFile(file);
    if (!match) {
      return {
        restored: false,
        reason: "No backup found for this file.",
      };
    }

    const previousPath = normalizePath(file.path);
    const adapter = this.app.vault.adapter;
    onInternalPathWrite?.(previousPath);

    if (adapter instanceof FileSystemAdapter) {
      const targetDiskPath = adapter.getFullPath(previousPath);
      const backupDiskPath = adapter.getFullPath(match.backupPath);
      await atomicReplaceDiskFile(backupDiskPath, targetDiskPath);
    } else {
      const data = await adapter.readBinary(match.backupPath);
      await this.app.vault.modifyBinary(file, data);
    }

    let renamedFrom: string | undefined;
    if (match.backupExtension.toLowerCase() !== file.extension.toLowerCase()) {
      const restoredPath = this.buildUniqueRestoredPath(
        file,
        match.backupExtension
      );
      onInternalPathWrite?.(restoredPath);
      await this.app.fileManager.renameFile(file, restoredPath);
      renamedFrom = previousPath;
    }

    if (historyManager) {
      historyManager.remove(previousPath);
      historyManager.remove(file.path);
      await historyManager.saveIfDirty();
    }

    return {
      restored: true,
      restoredPath: normalizePath(file.path),
      backupPath: match.backupPath,
      backupName: match.backupName,
      restoredBytes: match.backupSize,
      renamedFrom,
    };
  }
}
