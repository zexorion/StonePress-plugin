import { App, TFile, TFolder, normalizePath } from "obsidian";
import { getMediaType } from "../constants";
import { MediaItem, StonePressSettings } from "../types";

const WIKILINK_EMBED_REGEX = /!\[\[([^\]|#]+?)(?:#[^\]|]*)?(?:\|[^\]]+)?\]\]/g;
const MARKDOWN_EMBED_REGEX = /!\[[^\]]*\]\(([^)\s]+(?:\s+[^)]+)?)\)/g;

export class MediaScanner {
  constructor(
    private readonly app: App,
    private readonly settings: StonePressSettings
  ) {}

  private isExcluded(filePath: string): boolean {
    const normalized = normalizePath(filePath);
    const excluded = [
      ...this.settings.excludeFolders,
      this.settings.backupFolder.trim() || ".trash",
      this.app.vault.configDir,
    ]
      .map((f) => normalizePath(f.trim()))
      .filter((f) => f.length > 0);

    return excluded.some(
      (folder) => normalized === folder || normalized.startsWith(`${folder}/`)
    );
  }

  private toMediaItem(file: TFile): MediaItem | null {
    if (this.isExcluded(file.path)) return null;
    const type = getMediaType(file.extension);
    if (!type) return null;
    return {
      file,
      type,
      size: file.stat.size,
    };
  }

  async scanNote(noteFile: TFile): Promise<MediaItem[]> {
    const content = await this.app.vault.cachedRead(noteFile);
    const rawLinks = new Set<string>();

    let match: RegExpExecArray | null;
    WIKILINK_EMBED_REGEX.lastIndex = 0;
    while ((match = WIKILINK_EMBED_REGEX.exec(content)) !== null) {
      const target = match[1]?.trim();
      if (target) rawLinks.add(target);
    }

    MARKDOWN_EMBED_REGEX.lastIndex = 0;
    while ((match = MARKDOWN_EMBED_REGEX.exec(content)) !== null) {
      let target = match[1]?.trim() ?? "";
      // Strip optional title in markdown links: ![alt](path "title")
      const spaceIdx = target.indexOf(' "');
      if (spaceIdx !== -1) {
        target = target.slice(0, spaceIdx).trim();
      }
      if (target.startsWith("<") && target.endsWith(">")) {
        target = target.slice(1, -1).trim();
      }
      if (
        !target ||
        target.startsWith("http://") ||
        target.startsWith("https://") ||
        target.startsWith("data:")
      ) {
        continue;
      }
      try {
        target = decodeURIComponent(target);
      } catch {
        // Keep raw target if URI decoding fails
      }
      rawLinks.add(target);
    }

    const allVaultFiles = this.app.vault.getFiles();
    const seenPaths = new Set<string>();
    const results: MediaItem[] = [];

    for (const link of rawLinks) {
      let resolved = this.app.metadataCache.getFirstLinkpathDest(
        link,
        noteFile.path
      );

      // Preserve duplicate-filename disambiguation by note basename
      const basename = link.split("/").pop() ?? link;
      const duplicates = allVaultFiles.filter((f) => f.name === basename);
      if (duplicates.length > 1) {
        const specific = duplicates.find((f) =>
          f.path.includes(noteFile.basename)
        );
        if (specific) {
          resolved = specific;
        }
      }

      if (!resolved || seenPaths.has(resolved.path)) continue;
      seenPaths.add(resolved.path);

      const item = this.toMediaItem(resolved);
      if (item) results.push(item);
    }

    return results;
  }

  scanFolder(folder: TFolder): MediaItem[] {
    const prefix = folder.isRoot() ? "" : `${normalizePath(folder.path)}/`;
    const results: MediaItem[] = [];

    for (const file of this.app.vault.getFiles()) {
      if (prefix && !normalizePath(file.path).startsWith(prefix)) continue;
      const item = this.toMediaItem(file);
      if (item) results.push(item);
    }

    return results;
  }

  scanVault(): MediaItem[] {
    const results: MediaItem[] = [];
    for (const file of this.app.vault.getFiles()) {
      const item = this.toMediaItem(file);
      if (item) results.push(item);
    }
    return results;
  }
}
