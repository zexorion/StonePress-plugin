import { App, TFile, normalizePath } from "obsidian";

interface EditorPos {
  line: number;
  ch: number;
}

interface EditorLike {
  getValue(): string;
  offsetToPos(offset: number): EditorPos;
  replaceRange(replacement: string, from: EditorPos, to?: EditorPos): void;
}

interface MarkdownViewLike {
  file?: TFile | null;
  editor?: EditorLike;
  save?: () => Promise<void> | void;
}

interface LinkEdit {
  start: number;
  end: number;
  replacement: string;
}

const WIKILINK_REGEX = /!?\[\[([^\]|#]+)(#[^\]|]*)?(\|[^\]]*)?\]\]/g;
const MARKDOWN_LINK_REGEX =
  /!?\[([^\]]*)\]\((<[^>]+>|[^)\s]+)(\s+"[^"]*")?\)/g;

const INDEX_WAIT_TIMEOUT_MS = 400;
const INDEX_POLL_INTERVAL_MS = 40;

function getOpenMarkdownViews(app: App): MarkdownViewLike[] {
  if (typeof app.workspace?.getLeavesOfType !== "function") {
    return [];
  }
  const leaves = app.workspace.getLeavesOfType("markdown");
  const views: MarkdownViewLike[] = [];
  for (const leaf of leaves) {
    const view = leaf?.view as unknown as MarkdownViewLike | undefined;
    if (
      view &&
      view.file &&
      view.editor &&
      typeof view.editor.getValue === "function"
    ) {
      views.push(view);
    }
  }
  return views;
}

function getSearchNeedles(filterText: string): string[] {
  const needles = new Set<string>([
    filterText,
    filterText.replace(/ /g, "%20"),
    encodeURIComponent(filterText),
  ]);
  return Array.from(needles).filter((n) => n.length > 0);
}

function containsFilterText(content: string, filterText?: string): boolean {
  if (!filterText) return true;
  const needles = getSearchNeedles(filterText);
  return needles.some((needle) => content.includes(needle));
}

function getFileName(normalizedPath: string): string {
  const idx = normalizedPath.lastIndexOf("/");
  return idx === -1 ? normalizedPath : normalizedPath.slice(idx + 1);
}

function resolveRelativePath(baseDir: string, rawTarget: string): string {
  const unixTarget = rawTarget.replace(/\\/g, "/");
  const combined = baseDir ? `${baseDir}/${unixTarget}` : unixTarget;
  const parts: string[] = [];
  for (const seg of combined.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return normalizePath(parts.join("/"));
}

function rewriteMatchedLinkTarget(
  decodedTarget: string,
  noteDir: string,
  oldPath: string,
  newPath: string,
  oldName: string,
  newName: string
): string | null {
  const trimmed = decodedTarget.trim();
  if (!trimmed) return null;

  const leadingWs = decodedTarget.slice(0, decodedTarget.indexOf(trimmed));
  const trailingWs = decodedTarget.slice(
    decodedTarget.indexOf(trimmed) + trimmed.length
  );

  const unixTarget = trimmed.replace(/\\/g, "/");
  const normTarget = normalizePath(unixTarget);

  // 1. Exact vault-relative path match (e.g. "folder/Pasted image 1.png" or root "Pasted image 1.png")
  if (normTarget === oldPath && !unixTarget.startsWith("./") && !unixTarget.startsWith("../")) {
    const hasLeadingSlash = unixTarget.startsWith("/");
    return `${leadingWs}${hasLeadingSlash ? "/" : ""}${newPath}${trailingWs}`;
  }

  // 2. Shortest filename match (no folder separator in link, e.g. "Pasted image 1.png")
  if (!unixTarget.includes("/") && unixTarget === oldName) {
    return `${leadingWs}${newName}${trailingWs}`;
  }

  // 3. Relative path match (e.g. "./Pasted image 1.png", "../folder/Pasted image 1.png")
  if (unixTarget.endsWith(`/${oldName}`)) {
    const resolvedFromNote = resolveRelativePath(noteDir, unixTarget);
    const matchesRelative = resolvedFromNote === oldPath;
    const matchesSuffix =
      !unixTarget.startsWith("./") &&
      !unixTarget.startsWith("../") &&
      oldPath.endsWith(`/${normTarget}`);

    if (matchesRelative || matchesSuffix) {
      const prefix = unixTarget.slice(0, unixTarget.length - oldName.length);
      return `${leadingWs}${prefix}${newName}${trailingWs}`;
    }
  }

  return null;
}

function isPathIndexedInResolvedLinks(app: App, oldPath: string): boolean {
  const resolvedLinks = app.metadataCache?.resolvedLinks;
  if (!resolvedLinks) return false;
  for (const targetMap of Object.values(resolvedLinks)) {
    if (
      targetMap &&
      Object.prototype.hasOwnProperty.call(targetMap, oldPath)
    ) {
      return true;
    }
  }
  return false;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function encodePathPreservingSlashes(filePath: string): string {
  return filePath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

/**
 * Flushes (saves) open MarkdownView editors so Obsidian writes unsaved RAM buffers to disk.
 * When `filterText` is provided, only views whose live editor contains `filterText`
 * (or its URL-encoded equivalent) are saved.
 * Returns the number of matching open views.
 */
export async function flushOpenMarkdownEditors(
  app: App,
  filterText?: string
): Promise<number> {
  const views = getOpenMarkdownViews(app);
  let matchedCount = 0;

  for (const view of views) {
    const content = view.editor?.getValue() ?? "";
    if (!containsFilterText(content, filterText)) {
      continue;
    }
    matchedCount++;
    if (typeof view.save === "function") {
      try {
        await view.save();
      } catch {
        // Ignore individual editor save failures
      }
    }
  }

  return matchedCount;
}

async function syncStaleLinksInOpenEditors(
  app: App,
  oldPath: string,
  newPath: string
): Promise<void> {
  const oldName = getFileName(oldPath);
  const newName = getFileName(newPath);
  const views = getOpenMarkdownViews(app);

  for (const view of views) {
    const editor = view.editor;
    if (
      !editor ||
      typeof editor.offsetToPos !== "function" ||
      typeof editor.replaceRange !== "function"
    ) {
      continue;
    }

    const content = editor.getValue();
    if (!containsFilterText(content, oldName)) {
      continue;
    }

    const noteParent = view.file?.parent?.path ?? "";
    const noteDir =
      noteParent && noteParent !== "/" ? normalizePath(noteParent) : "";
    const edits: LinkEdit[] = [];

    // 1. Wikilinks: ![[target#heading|alias]] and [[target#heading|alias]]
    WIKILINK_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = WIKILINK_REGEX.exec(content)) !== null) {
      const fullMatch = match[0];
      const rawTarget = match[1];
      if (!rawTarget) continue;

      const updatedTarget = rewriteMatchedLinkTarget(
        rawTarget,
        noteDir,
        oldPath,
        newPath,
        oldName,
        newName
      );
      if (!updatedTarget || updatedTarget === rawTarget) continue;

      const prefixLen = fullMatch.startsWith("![[") ? 3 : 2;
      const start = match.index + prefixLen;
      const end = start + rawTarget.length;
      edits.push({ start, end, replacement: updatedTarget });
    }

    // 2. Markdown links: ![alt](target "title") and [alt](<target> "title")
    MARKDOWN_LINK_REGEX.lastIndex = 0;
    while ((match = MARKDOWN_LINK_REGEX.exec(content)) !== null) {
      const fullMatch = match[0];
      const rawToken = match[2];
      if (!rawToken) continue;

      const isAngleBracketed =
        rawToken.startsWith("<") && rawToken.endsWith(">");
      const innerRaw = isAngleBracketed ? rawToken.slice(1, -1) : rawToken;

      if (
        innerRaw.startsWith("http://") ||
        innerRaw.startsWith("https://") ||
        innerRaw.startsWith("data:") ||
        innerRaw.startsWith("mailto:")
      ) {
        continue;
      }

      let decoded = innerRaw;
      try {
        decoded = decodeURIComponent(innerRaw);
      } catch {
        // Keep raw target if URI decoding fails
      }

      const updatedDecoded = rewriteMatchedLinkTarget(
        decoded,
        noteDir,
        oldPath,
        newPath,
        oldName,
        newName
      );
      if (!updatedDecoded || updatedDecoded === decoded) continue;

      let replacementToken: string;
      if (isAngleBracketed) {
        replacementToken = `<${updatedDecoded}>`;
      } else if (innerRaw !== decoded) {
        replacementToken = encodePathPreservingSlashes(updatedDecoded);
      } else {
        replacementToken = updatedDecoded;
      }

      const altLen = match[1]?.length ?? 0;
      const start =
        match.index + (fullMatch.startsWith("!") ? 1 : 0) + 1 + altLen + 2;
      const end = start + rawToken.length;
      edits.push({ start, end, replacement: replacementToken });
    }

    if (edits.length === 0) {
      continue;
    }

    // Apply in reverse offset order so earlier offsets & cursor/undo remain intact
    edits.sort((a, b) => b.start - a.start);
    let lastAppliedStart = Infinity;
    let appliedAny = false;

    for (const edit of edits) {
      if (edit.end > lastAppliedStart) {
        continue;
      }
      editor.replaceRange(
        edit.replacement,
        editor.offsetToPos(edit.start),
        editor.offsetToPos(edit.end)
      );
      lastAppliedStart = edit.start;
      appliedAny = true;
    }

    if (appliedAny && typeof view.save === "function") {
      try {
        await view.save();
      } catch {
        // Ignore save errors
      }
    }
  }
}

/**
 * Flushes open markdown editors referencing `oldPath`, waits briefly for Obsidian's
 * metadataCache to index the link, renames the file via `fileManager.renameFile`,
 * and syncs any remaining stale links directly in open CodeMirror editor buffers.
 */
export async function renameFileAndSyncOpenEditors(
  app: App,
  file: TFile,
  oldPath: string,
  newPath: string
): Promise<void> {
  const normOldPath = normalizePath(oldPath);
  const normNewPath = normalizePath(newPath);
  const oldName = getFileName(normOldPath);

  const matchedOpenEditors = await flushOpenMarkdownEditors(app, oldName);

  if (matchedOpenEditors > 0) {
    const deadline = Date.now() + INDEX_WAIT_TIMEOUT_MS;
    while (
      !isPathIndexedInResolvedLinks(app, normOldPath) &&
      Date.now() < deadline
    ) {
      await sleep(INDEX_POLL_INTERVAL_MS);
    }
  }

  await app.fileManager.renameFile(file, normNewPath);

  await syncStaleLinksInOpenEditors(app, normOldPath, normNewPath);
}
