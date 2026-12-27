import * as fs from "fs/promises";
import { App, FileSystemAdapter, TFile, normalizePath } from "obsidian";
import { StonePressSettings } from "../types";

interface NodeFsCopy {
  copyFile(src: string, dest: string): Promise<void>;
}

const nodeFs = fs as unknown as NodeFsCopy;

export class BackupManager {
  constructor(
    private readonly app: App,
    private readonly settings: StonePressSettings
  ) {}

  getBackupFolderLabel(file: TFile): string {
    const parentName = file.parent?.name;
    if (!parentName || parentName === "/" || parentName === "") {
      return "Root_Org";
    }
    return `${parentName}_Org`;
  }

  getBackupFilePath(file: TFile): string {
    const root = this.settings.backupFolder.trim() || ".trash";
    const label = this.getBackupFolderLabel(file);
    return normalizePath(`${root}/${label}/${file.name}`);
  }

  async shouldSkipAlreadyCompressed(file: TFile): Promise<boolean> {
    if (!this.settings.enableBackup || !this.settings.skipIfAlreadyBackedUp) {
      return false;
    }

    const backupPath = this.getBackupFilePath(file);
    const adapter = this.app.vault.adapter;
    const exists = await adapter.exists(backupPath);
    if (!exists) return false;

    const backupStat = await adapter.stat(backupPath);
    if (!backupStat) return false;

    return file.stat.size <= backupStat.size;
  }

  async backupOriginal(
    file: TFile,
    originalBytes: ArrayBuffer
  ): Promise<string | undefined> {
    if (!this.settings.enableBackup) {
      return undefined;
    }

    const root = this.settings.backupFolder.trim() || ".trash";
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

    const root = this.settings.backupFolder.trim() || ".trash";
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
}
