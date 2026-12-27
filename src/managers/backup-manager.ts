import * as crypto from "crypto";
import * as fsSync from "fs";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { App, FileSystemAdapter, TFile, normalizePath } from "obsidian";
import { StonePressSettings } from "../types";
import type { HistoryManager } from "./history-manager";
import { renameFileAndSyncOpenEditors } from "./link-sync";

interface NodeFsSyncOps {
  existsSync(filePath: string): boolean;
  statSync(filePath: string): { size: number };
}

interface NodeFsOps {
  copyFile(src: string, dest: string): Promise<void>;
  writeFile(filePath: string, data: Uint8Array): Promise<void>;
  rename(oldPath: string, newPath: string): Promise<void>;
  mkdtemp(prefix: string): Promise<string>;
  rm(targetPath: string, options: { recursive?: boolean; force: boolean }): Promise<void>;
}

interface NodeOsOps {
  tmpdir(): string;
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

const nodeFsSync = fsSync as unknown as NodeFsSyncOps;
const nodeFs = fs as unknown as NodeFsOps;
const nodeOs = os as unknown as NodeOsOps;
const nodePath = path as unknown as NodePathOps;
const nodeCrypto = crypto as unknown as NodeCrypto;

const MAX_PLAIN_LABEL_LENGTH = 100;
const ROOT_BACKUP_LABEL = "__root_Org";
const LEGACY_ROOT_BACKUP_LABEL = "Root_Org";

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

export async function atomicWriteBufferToDisk(
  data: ArrayBuffer,
  targetDiskPath: string
): Promise<void> {
  const dir = nodePath.dirname(targetDiskPath);
  const base = nodePath.basename(targetDiskPath);
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const siblingTmpPath = nodePath.join(dir, `.${base}.stonepress-tmp-${suffix}`);

  try {
    await nodeFs.writeFile(siblingTmpPath, new Uint8Array(data));
    await nodeFs.rename(siblingTmpPath, targetDiskPath);
  } catch (err) {
    await nodeFs.rm(siblingTmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

export function buildBackupFolderLabel(parentPath: string): string {
  const clean = normalizePath(parentPath);
  if (!clean || clean === "/") {
    return ROOT_BACKUP_LABEL;
  }

  const segments = clean.split("/").filter((s) => s.length > 0);
  if (segments.length === 0) {
    return ROOT_BACKUP_LABEL;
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
      return LEGACY_ROOT_BACKUP_LABEL;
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
   * 1. Collision-safe folder label (`__root_Org` for root, `<Parent>_Org` for top-level, `<A__B>_Org` for nested)
   *    before legacy `<Parent>_Org` / `Root_Org` label.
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

  /**
   * Checks whether a legacy backup folder label (e.g. `Projects_Org` or `Root_Org`) is owned
   * by a distinct top-level folder file in the vault (`Projects/a.png` or `Root/a.png`),
   * so nested/root files never mistakenly claim another folder's primary backup.
   */
  private isLegacyCandidateOwnedByTopLevelFile(
    file: TFile,
    candidate: BackupCandidate
  ): boolean {
    if (!candidate.isLegacyLocation) {
      return false;
    }

    const ownerFolder = candidate.folderLabel.endsWith("_Org")
      ? candidate.folderLabel.slice(0, -4)
      : candidate.folderLabel;
    if (!ownerFolder) {
      return false;
    }

    const filePath = normalizePath(file.path);
    const possibleOwnerPaths = [
      normalizePath(`${ownerFolder}/${candidate.backupName}`),
      normalizePath(`${ownerFolder}/${file.name}`),
    ];

    return possibleOwnerPaths.some(
      (ownerPath) =>
        ownerPath !== filePath &&
        this.app.vault.getAbstractFileByPath(ownerPath) !== null
    );
  }

  findBackupPathInSet(file: TFile, backupFileSet: Set<string>): string | null {
    for (const candidate of this.getBackupCandidatePaths(file)) {
      if (this.isLegacyCandidateOwnedByTopLevelFile(file, candidate)) {
        continue;
      }
      if (backupFileSet.has(candidate.backupPath)) {
        return candidate.backupPath;
      }
    }
    return null;
  }

  hasBackupSync(file: TFile): boolean {
    const adapter = this.app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) {
      return false;
    }
    for (const candidate of this.getBackupCandidatePaths(file)) {
      if (this.isLegacyCandidateOwnedByTopLevelFile(file, candidate)) {
        continue;
      }
      const diskPath = adapter.getFullPath(candidate.backupPath);
      if (nodeFsSync.existsSync(diskPath)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Returns true if a restorable backup exists:
   * - Always true when a backup exists and `historyManager` has a tracked entry for this file.
   * - Otherwise true when any matching backup differs in extension or byte size (hides Restore when already restored).
   */
  canRestoreFromBackupSync(
    file: TFile,
    historyManager?: HistoryManager
  ): boolean {
    const adapter = this.app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) {
      return false;
    }

    const hasHistoryEntry = Boolean(historyManager?.getEntry(file.path));

    let currentSize = file.stat.size;
    try {
      const currentDiskPath = adapter.getFullPath(file.path);
      if (nodeFsSync.existsSync(currentDiskPath)) {
        currentSize = nodeFsSync.statSync(currentDiskPath).size;
      }
    } catch {
      // Fall back to cached file.stat.size
    }

    for (const candidate of this.getBackupCandidatePaths(file)) {
      if (this.isLegacyCandidateOwnedByTopLevelFile(file, candidate)) {
        continue;
      }
      const diskPath = adapter.getFullPath(candidate.backupPath);
      if (!nodeFsSync.existsSync(diskPath)) {
        continue;
      }
      if (hasHistoryEntry) {
        return true;
      }
      try {
        const backupSize = nodeFsSync.statSync(diskPath).size;
        const sameExt =
          candidate.backupExtension.toLowerCase() ===
          file.extension.toLowerCase();
        if (!sameExt || currentSize !== backupSize) {
          return true;
        }
      } catch {
        continue;
      }
    }
    return false;
  }

  async canRestoreFromBackup(
    file: TFile,
    historyManager?: HistoryManager
  ): Promise<boolean> {
    const adapter = this.app.vault.adapter;
    const hasHistoryEntry = Boolean(historyManager?.getEntry(file.path));
    const currentStat = await adapter.stat(file.path);
    const currentSize = currentStat?.size ?? file.stat.size;

    for (const candidate of this.getBackupCandidatePaths(file)) {
      if (this.isLegacyCandidateOwnedByTopLevelFile(file, candidate)) {
        continue;
      }
      if (!(await adapter.exists(candidate.backupPath))) {
        continue;
      }
      if (hasHistoryEntry) {
        return true;
      }
      const backupStat = await adapter.stat(candidate.backupPath);
      if (!backupStat) {
        continue;
      }
      const sameExt =
        candidate.backupExtension.toLowerCase() ===
        file.extension.toLowerCase();
      if (!sameExt || currentSize !== backupStat.size) {
        return true;
      }
    }
    return false;
  }

  async findBackupForFile(file: TFile): Promise<BackupMatch | null> {
    const adapter = this.app.vault.adapter;
    for (const candidate of this.getBackupCandidatePaths(file)) {
      if (this.isLegacyCandidateOwnedByTopLevelFile(file, candidate)) {
        continue;
      }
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

    const freshStat = await this.app.vault.adapter.stat(file.path);
    const currentSize = freshStat?.size ?? file.stat.size;
    return currentSize < match.backupSize;
  }

  async backupOriginal(
    file: TFile,
    originalBytes: ArrayBuffer
  ): Promise<string | undefined> {
    if (!this.settings.enableBackup) {
      return undefined;
    }

    // Preserve any existing backup (primary or legacy, including pre-conversion extensions)
    const existing = await this.findBackupForFile(file);
    if (existing) {
      return existing.folderLabel;
    }

    const root = this.getBackupRoot();
    const label = this.getBackupFolderLabel(file);
    const dirPath = normalizePath(`${root}/${label}`);
    const backupPath = normalizePath(`${dirPath}/${file.name}`);

    const adapter = this.app.vault.adapter;
    if (!(await adapter.exists(root))) {
      await adapter.mkdir(root);
    }
    if (!(await adapter.exists(dirPath))) {
      await adapter.mkdir(dirPath);
    }

    if (adapter instanceof FileSystemAdapter) {
      await atomicWriteBufferToDisk(
        originalBytes,
        adapter.getFullPath(backupPath)
      );
    } else {
      await adapter.writeBinary(backupPath, originalBytes);
    }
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

    // Preserve any existing backup (primary or legacy, including pre-conversion extensions)
    const existing = await this.findBackupForFile(file);
    if (existing) {
      return existing.folderLabel;
    }

    const root = this.getBackupRoot();
    const label = this.getBackupFolderLabel(file);
    const dirPath = normalizePath(`${root}/${label}`);
    const backupPath = normalizePath(`${dirPath}/${file.name}`);

    if (!(await adapter.exists(root))) {
      await adapter.mkdir(root);
    }
    if (!(await adapter.exists(dirPath))) {
      await adapter.mkdir(dirPath);
    }

    const backupDiskPath = adapter.getFullPath(backupPath);
    await atomicReplaceDiskFile(sourceDiskPath, backupDiskPath);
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
    const needsRename =
      match.backupExtension.toLowerCase() !== file.extension.toLowerCase();

    let rollbackTmpDir: string | null = null;
    let rollbackDiskPath: string | null = null;
    let rollbackBuffer: ArrayBuffer | null = null;

    try {
      // Save pre-restore snapshot when an extension rename will follow, for safe rollback
      if (needsRename) {
        if (adapter instanceof FileSystemAdapter) {
          rollbackTmpDir = await nodeFs.mkdtemp(
            nodePath.join(nodeOs.tmpdir(), "stonepress-restore-")
          );
          rollbackDiskPath = nodePath.join(rollbackTmpDir, "pre-restore");
          await nodeFs.copyFile(
            adapter.getFullPath(previousPath),
            rollbackDiskPath
          );
        } else {
          rollbackBuffer = await this.app.vault.readBinary(file);
        }
      }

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
      if (needsRename) {
        const restoredPath = this.buildUniqueRestoredPath(
          file,
          match.backupExtension
        );
        onInternalPathWrite?.(restoredPath);
        try {
          await renameFileAndSyncOpenEditors(
            this.app,
            file,
            previousPath,
            restoredPath
          );
          renamedFrom = previousPath;
        } catch (renameErr) {
          if (adapter instanceof FileSystemAdapter && rollbackDiskPath) {
            await atomicReplaceDiskFile(
              rollbackDiskPath,
              adapter.getFullPath(previousPath)
            ).catch(() => undefined);
          } else if (rollbackBuffer) {
            await this.app.vault
              .modifyBinary(file, rollbackBuffer)
              .catch(() => undefined);
          }
          throw renameErr;
        }
      }

      if (historyManager) {
        historyManager.remove(previousPath);
        historyManager.remove(file.path);
        try {
          await historyManager.saveIfDirty();
        } catch (histErr) {
          console.warn(
            "StonePress: failed to update compression history after restore",
            histErr
          );
        }
      }

      return {
        restored: true,
        restoredPath: normalizePath(file.path),
        backupPath: match.backupPath,
        backupName: match.backupName,
        restoredBytes: match.backupSize,
        renamedFrom,
      };
    } finally {
      if (rollbackTmpDir) {
        await nodeFs
          .rm(rollbackTmpDir, { recursive: true, force: true })
          .catch(() => undefined);
      }
    }
  }
}
