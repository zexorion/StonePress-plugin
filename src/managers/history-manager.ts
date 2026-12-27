import * as crypto from "crypto";
import * as fs from "fs";
import { App, FileSystemAdapter, TFile, normalizePath } from "obsidian";
import { getMediaType } from "../constants";
import {
  CompressionHistoryEntry,
  CompressionHistoryIndex,
  HistoryLookupResult,
  HistoryStats,
  ImportBackupsResult,
  StonePressSettings,
} from "../types";
import { BackupManager } from "./backup-manager";

interface NodeHash {
  update(data: Uint8Array): NodeHash;
  digest(encoding: "hex"): string;
}

interface NodeCrypto {
  createHash(algorithm: "sha256"): NodeHash;
}

interface NodeReadStream {
  on(event: "data", listener: (chunk: Uint8Array) => void): NodeReadStream;
  on(event: "end", listener: () => void): NodeReadStream;
  on(event: "error", listener: (err: unknown) => void): NodeReadStream;
}

interface NodeFsStream {
  createReadStream(filePath: string): NodeReadStream;
}

const nodeCrypto = crypto as unknown as NodeCrypto;
const nodeFsStream = fs as unknown as NodeFsStream;

const SHORT_HASH_LENGTH = 16;

function isValidEntry(value: unknown): value is CompressionHistoryEntry {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.hash === "string" &&
    typeof candidate.size === "number" &&
    typeof candidate.mtime === "number" &&
    typeof candidate.originalBytes === "number" &&
    typeof candidate.compressedAt === "string" &&
    typeof candidate.preset === "string" &&
    typeof candidate.count === "number"
  );
}

export class HistoryManager {
  private index: CompressionHistoryIndex = { version: 1, entries: {} };
  private dirty = false;
  private readonly pluginId: string;

  constructor(
    private readonly app: App,
    private readonly settings: StonePressSettings,
    pluginId = "stonepress"
  ) {
    this.pluginId = pluginId;
  }

  getIndexPath(): string {
    return normalizePath(
      `${this.app.vault.configDir}/plugins/${this.pluginId}/compressed-index.json`
    );
  }

  async load(): Promise<void> {
    const adapter = this.app.vault.adapter;
    const indexPath = this.getIndexPath();

    try {
      if (!(await adapter.exists(indexPath))) {
        this.index = { version: 1, entries: {} };
        this.dirty = false;
        return;
      }

      const raw = await adapter.read(indexPath);
      const parsed: unknown = JSON.parse(raw);

      if (
        parsed &&
        typeof parsed === "object" &&
        (parsed as Record<string, unknown>).version === 1 &&
        typeof (parsed as Record<string, unknown>).entries === "object" &&
        (parsed as Record<string, unknown>).entries !== null
      ) {
        const rawEntries = (parsed as { entries: Record<string, unknown> }).entries;
        const cleanEntries: Record<string, CompressionHistoryEntry> = {};

        for (const [key, val] of Object.entries(rawEntries)) {
          if (isValidEntry(val)) {
            cleanEntries[normalizePath(key)] = val;
          }
        }

        this.index = { version: 1, entries: cleanEntries };
        this.dirty = false;
        return;
      }
    } catch {
      // Corrupted or unreadable index: reset cleanly
    }

    this.index = { version: 1, entries: {} };
    this.dirty = false;
  }

  async save(): Promise<void> {
    const adapter = this.app.vault.adapter;
    const indexPath = this.getIndexPath();
    const pluginsDir = normalizePath(`${this.app.vault.configDir}/plugins`);
    const pluginDir = normalizePath(`${pluginsDir}/${this.pluginId}`);

    if (!(await adapter.exists(this.app.vault.configDir))) {
      await adapter.mkdir(this.app.vault.configDir);
    }
    if (!(await adapter.exists(pluginsDir))) {
      await adapter.mkdir(pluginsDir);
    }
    if (!(await adapter.exists(pluginDir))) {
      await adapter.mkdir(pluginDir);
    }

    await adapter.write(indexPath, JSON.stringify(this.index));
    this.dirty = false;
  }

  async saveIfDirty(): Promise<void> {
    if (this.dirty) {
      await this.save();
    }
  }

  getEntry(filePath: string): CompressionHistoryEntry | undefined {
    return this.index.entries[normalizePath(filePath)];
  }

  async computeFileHash(filePath: string): Promise<string> {
    const normalized = normalizePath(filePath);
    const adapter = this.app.vault.adapter;

    if (adapter instanceof FileSystemAdapter) {
      const diskPath = adapter.getFullPath(normalized);
      return await new Promise<string>((resolve, reject) => {
        const hash = nodeCrypto.createHash("sha256");
        const stream = nodeFsStream.createReadStream(diskPath);
        stream.on("data", (chunk: Uint8Array) => {
          hash.update(chunk);
        });
        stream.on("end", () => {
          resolve(hash.digest("hex").slice(0, SHORT_HASH_LENGTH));
        });
        stream.on("error", (err: unknown) => {
          reject(err instanceof Error ? err : new Error(String(err)));
        });
      });
    }

    const buffer = await adapter.readBinary(normalized);
    return nodeCrypto
      .createHash("sha256")
      .update(new Uint8Array(buffer))
      .digest("hex")
      .slice(0, SHORT_HASH_LENGTH);
  }

  async lookup(
    file: TFile,
    backupManager?: BackupManager
  ): Promise<HistoryLookupResult> {
    const normalizedPath = normalizePath(file.path);

    if (this.settings.trackCompressionHistory) {
      const existing = this.index.entries[normalizedPath];

      if (existing) {
        // 1. Fast-path O(1): exact match on cached size & mtime (zero disk I/O)
        if (
          existing.size === file.stat.size &&
          existing.mtime === file.stat.mtime
        ) {
          return {
            alreadyCompressed: true,
            source: "history",
            entry: existing,
          };
        }

        // Re-check fresh disk stat in case Obsidian's TFile.stat is slightly stale
        const diskStat = await this.app.vault.adapter.stat(normalizedPath);
        const currentSize = diskStat?.size ?? file.stat.size;
        const currentMtime = diskStat?.mtime ?? file.stat.mtime;

        if (existing.size === currentSize && existing.mtime === currentMtime) {
          return {
            alreadyCompressed: true,
            source: "history",
            entry: existing,
          };
        }

        // Same size but different mtime: verify by content hash
        if (existing.size === currentSize) {
          try {
            const hash = await this.computeFileHash(normalizedPath);
            if (hash === existing.hash) {
              existing.mtime = currentMtime;
              this.dirty = true;
              await this.save();
              return {
                alreadyCompressed: true,
                source: "history",
                entry: existing,
              };
            }
          } catch {
            // Fall through to treat as not compressed
          }
        }

        // 3. External modification: size/mtime changed and hash does not match
        return { alreadyCompressed: false };
      }

      // 2. Rename/move fallback: find entries with matching size and verify hash
      const sizeMatches = Object.entries(this.index.entries).filter(
        ([, entry]) => entry.size === file.stat.size
      );

      if (sizeMatches.length > 0) {
        try {
          const hash = await this.computeFileHash(normalizedPath);
          const matched = sizeMatches.find(([, entry]) => entry.hash === hash);
          if (matched) {
            const [oldPath, matchedEntry] = matched;
            const diskStat = await this.app.vault.adapter.stat(normalizedPath);
            const currentMtime = diskStat?.mtime ?? file.stat.mtime;
            const updatedEntry: CompressionHistoryEntry = {
              ...matchedEntry,
              mtime: currentMtime,
            };

            const oldStillExists = await this.app.vault.adapter.exists(oldPath);
            if (!oldStillExists) {
              delete this.index.entries[oldPath];
            }
            this.index.entries[normalizedPath] = updatedEntry;
            this.dirty = true;
            await this.save();

            return {
              alreadyCompressed: true,
              source: "history",
              entry: updatedEntry,
            };
          }
        } catch {
          // If hashing fails, proceed to legacy fallback
        }
      }
    }

    // 4. Legacy fallback: check BackupManager if no history entry exists
    if (backupManager && this.settings.skipIfAlreadyBackedUp) {
      const backedUp = await backupManager.shouldSkipAlreadyCompressed(file);
      if (backedUp) {
        return {
          alreadyCompressed: true,
          source: "backup",
        };
      }
    }

    return { alreadyCompressed: false };
  }

  async record(
    file: TFile,
    originalBytes: number,
    preset: string,
    previousPath?: string
  ): Promise<CompressionHistoryEntry | null> {
    if (!this.settings.trackCompressionHistory) {
      return null;
    }

    const finalPath = normalizePath(file.path);
    const prevNormalized = previousPath ? normalizePath(previousPath) : finalPath;

    const prevEntry =
      this.index.entries[finalPath] ??
      (prevNormalized !== finalPath
        ? this.index.entries[prevNormalized]
        : undefined);

    if (prevNormalized !== finalPath && this.index.entries[prevNormalized]) {
      delete this.index.entries[prevNormalized];
    }

    const diskStat = await this.app.vault.adapter.stat(finalPath);
    const size = diskStat?.size ?? file.stat.size;
    const mtime = diskStat?.mtime ?? file.stat.mtime;
    const hash = await this.computeFileHash(finalPath);

    const entry: CompressionHistoryEntry = {
      hash,
      size,
      mtime,
      originalBytes: prevEntry ? prevEntry.originalBytes : originalBytes,
      compressedAt: new Date().toISOString(),
      preset,
      count: prevEntry ? prevEntry.count + 1 : 1,
    };

    this.index.entries[finalPath] = entry;
    this.dirty = true;
    return entry;
  }

  async importFromBackups(
    backupManager: BackupManager
  ): Promise<ImportBackupsResult> {
    const adapter = this.app.vault.adapter;
    const root = normalizePath(this.settings.backupFolder.trim() || ".trash");

    if (!(await adapter.exists(root))) {
      return { imported: 0, skipped: 0 };
    }

    const rootListing = await adapter.list(root);
    const orgFolders = rootListing.folders.filter((folder) =>
      folder.endsWith("_Org")
    );

    if (orgFolders.length === 0) {
      return { imported: 0, skipped: 0 };
    }

    const backupFileSet = new Set<string>();
    for (const orgFolder of orgFolders) {
      const listing = await adapter.list(orgFolder);
      for (const backupFile of listing.files) {
        backupFileSet.add(normalizePath(backupFile));
      }
    }

    if (backupFileSet.size === 0) {
      return { imported: 0, skipped: 0 };
    }

    const excludedPrefixes = [
      ...this.settings.excludeFolders,
      root,
      this.app.vault.configDir,
    ]
      .map((f) => normalizePath(f.trim()))
      .filter((f) => f.length > 0);

    let imported = 0;
    let skipped = 0;

    for (const file of this.app.vault.getFiles()) {
      const normalizedPath = normalizePath(file.path);
      if (
        excludedPrefixes.some(
          (prefix) =>
            normalizedPath === prefix ||
            normalizedPath.startsWith(`${prefix}/`)
        )
      ) {
        continue;
      }

      if (!getMediaType(file.extension)) {
        continue;
      }

      const label = backupManager.getBackupFolderLabel(file);
      const candidates: string[] = [
        normalizePath(`${root}/${label}/${file.name}`),
      ];

      const ext = file.extension.toLowerCase();
      if (ext === "mp3") {
        candidates.push(normalizePath(`${root}/${label}/${file.basename}.wav`));
      } else if (ext === "webp") {
        candidates.push(
          normalizePath(`${root}/${label}/${file.basename}.png`),
          normalizePath(`${root}/${label}/${file.basename}.jpg`),
          normalizePath(`${root}/${label}/${file.basename}.jpeg`)
        );
      }

      const matchedBackupPath = candidates.find((c) => backupFileSet.has(c));
      if (!matchedBackupPath) {
        continue;
      }

      const backupStat = await adapter.stat(matchedBackupPath);
      const currentStat = await adapter.stat(normalizedPath);
      if (!backupStat || !currentStat) {
        continue;
      }

      if (currentStat.size > backupStat.size) {
        continue;
      }

      const existing = this.index.entries[normalizedPath];
      if (
        existing &&
        existing.size === currentStat.size &&
        existing.mtime === currentStat.mtime
      ) {
        skipped++;
        continue;
      }

      try {
        const hash = await this.computeFileHash(normalizedPath);
        this.index.entries[normalizedPath] = {
          hash,
          size: currentStat.size,
          mtime: currentStat.mtime,
          originalBytes: backupStat.size,
          compressedAt: new Date(currentStat.mtime).toISOString(),
          preset: "imported:backup",
          count: existing ? existing.count : 1,
        };
        this.dirty = true;
        imported++;
      } catch {
        // Skip unreadable files
      }
    }

    if (imported > 0) {
      await this.save();
    }

    return { imported, skipped };
  }

  async pruneMissing(): Promise<number> {
    const adapter = this.app.vault.adapter;
    const paths = Object.keys(this.index.entries);
    let pruned = 0;

    for (const filePath of paths) {
      if (!(await adapter.exists(filePath))) {
        delete this.index.entries[filePath];
        pruned++;
      }
    }

    if (pruned > 0) {
      this.dirty = true;
      await this.save();
    }

    return pruned;
  }

  async clear(): Promise<void> {
    this.index = { version: 1, entries: {} };
    this.dirty = true;
    await this.save();
  }

  getStats(): HistoryStats {
    const count = Object.keys(this.index.entries).length;
    const bytes = new TextEncoder().encode(JSON.stringify(this.index)).byteLength;
    return { count, bytes };
  }
}
