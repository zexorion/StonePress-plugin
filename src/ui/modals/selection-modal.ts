import { App, Modal } from "obsidian";
import { formatBytes } from "../../constants";
import { MediaItem, MediaType } from "../../types";

function formatShortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function buildCompressedTooltip(item: MediaItem): string {
  const entry = item.historyEntry;
  if (entry) {
    const timesLabel = entry.count === 1 ? "1 time" : `${entry.count} times`;
    return [
      `Compressed: ${formatShortDate(entry.compressedAt)}`,
      `Preset: ${entry.preset}`,
      `Count: ${timesLabel}`,
      `Original size: ${formatBytes(entry.originalBytes)}`,
    ].join("\n");
  }
  if (item.compressedSource === "backup") {
    return "Detected from existing backup file";
  }
  return "Already compressed";
}

function getParentDisplayPath(filePath: string): string {
  const idx = filePath.lastIndexOf("/");
  if (idx <= 0) return "";
  return filePath.slice(0, idx);
}

export class SelectionModal extends Modal {
  private readonly selectedPaths = new Set<string>();
  private activeFilter: MediaType | "all" = "all";
  private hideCompressed = false;
  private hideCompressedCheckbox: HTMLInputElement | null = null;
  private listEl!: HTMLElement;
  private summaryEl!: HTMLElement;
  private compressBtn!: HTMLButtonElement;
  private filterButtons = new Map<MediaType | "all", HTMLButtonElement>();
  private resolved = false;

  constructor(
    app: App,
    private readonly titleText: string,
    private readonly items: MediaItem[],
    private readonly onConfirm: (selected: MediaItem[]) => void
  ) {
    super(app);
    // Default selection: only uncompressed (new) items are checked
    for (const item of items) {
      if (!item.alreadyCompressed) {
        this.selectedPaths.add(item.file.path);
      }
    }
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    this.modalEl.addClass("stonepress-modal-container");
    contentEl.addClass("stonepress-modal");

    this.titleEl.setText(this.titleText);

    const compressedCount = this.items.filter((i) => i.alreadyCompressed).length;
    const newCount = this.items.length - compressedCount;
    const allCompressed = this.items.length > 0 && compressedCount === this.items.length;
    const isMixed = compressedCount > 0 && newCount > 0;

    // Status banner (Cases 4 & 5; omitted cleanly in Case 3)
    if (allCompressed) {
      const banner = contentEl.createDiv({
        cls: "stonepress-banner stonepress-banner-warning",
      });
      banner.setText(
        this.items.length === 1
          ? "This file was already compressed. Check it below if you want to re-compress it."
          : `All ${this.items.length} files were already compressed. Check files below if you want to re-compress them.`
      );
    } else if (isMixed) {
      const banner = contentEl.createDiv({
        cls: "stonepress-banner stonepress-banner-info",
      });
      banner.setText(
        `${compressedCount} of ${this.items.length} files were already compressed and are unchecked by default.`
      );
    }

    // Filter pills row
    const filterRow = contentEl.createDiv({ cls: "stonepress-filter-row" });
    const counts: Record<MediaType | "all", number> = {
      all: this.items.length,
      image: this.items.filter((i) => i.type === "image").length,
      video: this.items.filter((i) => i.type === "video").length,
      audio: this.items.filter((i) => i.type === "audio").length,
    };

    const filters: Array<{ key: MediaType | "all"; label: string }> = [
      { key: "all", label: `All (${counts.all})` },
      { key: "image", label: `Images (${counts.image})` },
      { key: "video", label: `Videos (${counts.video})` },
      { key: "audio", label: `Audio (${counts.audio})` },
    ];

    for (const f of filters) {
      if (f.key !== "all" && counts[f.key] === 0) continue;
      const btn = filterRow.createEl("button", {
        text: f.label,
        cls: "stonepress-filter-btn",
      });
      if (f.key === this.activeFilter) {
        btn.addClass("is-active");
      }
      btn.addEventListener("click", () => {
        this.activeFilter = f.key;
        this.updateFilterButtons();
        this.selectNewByFilter(f.key);
        this.renderList();
      });
      this.filterButtons.set(f.key, btn);
    }

    // Bulk actions & filter toggle row
    const actionsRow = contentEl.createDiv({ cls: "stonepress-actions-row" });
    const actionsLeft = actionsRow.createDiv({ cls: "stonepress-actions-group" });

    if (compressedCount === 0) {
      const selectAllBtn = actionsLeft.createEl("button", {
        text: "Select all",
      });
      selectAllBtn.addEventListener("click", () => {
        for (const item of this.getItemsInActiveTypeFilter()) {
          this.selectedPaths.add(item.file.path);
        }
        this.renderList();
      });
    } else {
      if (newCount > 0) {
        const selectNewBtn = actionsLeft.createEl("button", {
          text: "Select new only",
        });
        selectNewBtn.addEventListener("click", () => {
          for (const item of this.getItemsInActiveTypeFilter()) {
            if (item.alreadyCompressed) {
              this.selectedPaths.delete(item.file.path);
            } else {
              this.selectedPaths.add(item.file.path);
            }
          }
          this.renderList();
        });
      }

      const selectAllInclBtn = actionsLeft.createEl("button", {
        text: "Select all (incl. compressed)",
      });
      selectAllInclBtn.addEventListener("click", () => {
        if (this.hideCompressed) {
          this.hideCompressed = false;
          if (this.hideCompressedCheckbox) {
            this.hideCompressedCheckbox.checked = false;
          }
        }
        for (const item of this.getItemsInActiveTypeFilter()) {
          this.selectedPaths.add(item.file.path);
        }
        this.renderList();
      });
    }

    const clearBtn = actionsLeft.createEl("button", { text: "Clear all" });
    clearBtn.addEventListener("click", () => {
      for (const item of this.getItemsInActiveTypeFilter()) {
        this.selectedPaths.delete(item.file.path);
      }
      this.renderList();
    });

    if (isMixed) {
      const toggleLabel = actionsRow.createEl("label", {
        cls: "stonepress-toggle-label",
      });
      const toggleCb = toggleLabel.createEl("input", { type: "checkbox" });
      toggleCb.checked = this.hideCompressed;
      toggleCb.addEventListener("change", () => {
        this.hideCompressed = toggleCb.checked;
        this.renderList();
      });
      this.hideCompressedCheckbox = toggleCb;
      toggleLabel.createSpan({ text: "Hide already compressed" });
    }

    // File list
    this.listEl = contentEl.createDiv({ cls: "stonepress-file-list" });

    // Footer
    const footer = contentEl.createDiv({ cls: "stonepress-footer" });
    this.summaryEl = footer.createSpan({ cls: "stonepress-summary" });

    const btnGroup = footer.createDiv({ cls: "stonepress-footer-buttons" });
    const cancelBtn = btnGroup.createEl("button", { text: "Cancel" });
    cancelBtn.addEventListener("click", () => this.close());

    this.compressBtn = btnGroup.createEl("button", {
      text: "Compress selected",
      cls: "mod-cta",
    });
    this.compressBtn.addEventListener("click", () => {
      this.confirmSelection();
    });

    this.scope.register([], "Enter", (evt: KeyboardEvent) => {
      const activeEl =
        typeof activeDocument !== "undefined"
          ? activeDocument.activeElement
          : null;
      if (activeEl === cancelBtn || activeEl === clearBtn) {
        return true;
      }
      if (this.compressBtn.disabled) {
        evt.preventDefault();
        return false;
      }
      evt.preventDefault();
      this.confirmSelection();
      return false;
    });

    this.renderList();

    if (!this.compressBtn.disabled) {
      this.compressBtn.focus();
      if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        window.requestAnimationFrame(() => {
          if (!this.resolved && !this.compressBtn.disabled) {
            this.compressBtn.focus();
          }
        });
      }
    }
  }

  private confirmSelection(): void {
    if (this.resolved || this.compressBtn.disabled) return;
    this.resolved = true;
    const chosen = this.items
      .filter((i) => this.selectedPaths.has(i.file.path))
      .map((i) =>
        i.alreadyCompressed ? { ...i, forceRecompress: true } : i
      );
    this.close();
    this.onConfirm(chosen);
  }

  onClose(): void {
    this.modalEl.removeClass("stonepress-modal-container");
    this.contentEl.empty();
    if (!this.resolved) {
      this.onConfirm([]);
    }
  }

  private getItemsInActiveTypeFilter(): MediaItem[] {
    if (this.activeFilter === "all") return this.items;
    return this.items.filter((i) => i.type === this.activeFilter);
  }

  private getVisibleItems(): MediaItem[] {
    return this.getItemsInActiveTypeFilter().filter(
      (i) => !this.hideCompressed || !i.alreadyCompressed
    );
  }

  private selectNewByFilter(filter: MediaType | "all"): void {
    this.selectedPaths.clear();
    for (const item of this.items) {
      if (item.alreadyCompressed) continue;
      if (filter === "all" || item.type === filter) {
        this.selectedPaths.add(item.file.path);
      }
    }
  }

  private updateFilterButtons(): void {
    for (const [key, btn] of this.filterButtons.entries()) {
      btn.toggleClass("is-active", key === this.activeFilter);
    }
  }

  private updateSummary(): void {
    const selected = this.items.filter((i) =>
      this.selectedPaths.has(i.file.path)
    );
    const recompressCount = selected.filter((i) => i.alreadyCompressed).length;
    const totalBytes = selected.reduce((sum, i) => sum + i.size, 0);

    if (recompressCount > 0) {
      this.summaryEl.setText(
        `${selected.length} selected (${formatBytes(totalBytes)}) · ${recompressCount} re-compress`
      );
      this.compressBtn.setText(
        `Compress selected (${selected.length} · ${recompressCount} re-compress)`
      );
    } else {
      this.summaryEl.setText(
        `${selected.length} selected (${formatBytes(totalBytes)})`
      );
      this.compressBtn.setText(
        selected.length > 0
          ? `Compress selected (${selected.length})`
          : "Compress selected"
      );
    }

    this.compressBtn.disabled = selected.length === 0;
  }

  private renderList(): void {
    this.listEl.empty();
    const visible = this.getVisibleItems();

    if (visible.length === 0) {
      const emptyEl = this.listEl.createDiv({ cls: "stonepress-empty-state" });
      emptyEl.setText(
        this.hideCompressed
          ? "All files in this view are already compressed. Uncheck \"Hide already compressed\" to view them."
          : "No media files match this filter."
      );
      this.updateSummary();
      return;
    }

    for (const item of visible) {
      const isSelected = this.selectedPaths.has(item.file.path);
      const row = this.listEl.createEl("label", { cls: "stonepress-file-row" });
      if (item.alreadyCompressed) {
        row.addClass("is-compressed");
      }
      if (isSelected) {
        row.addClass("is-selected");
      }

      const cb = row.createEl("input", {
        type: "checkbox",
        cls: "stonepress-file-checkbox",
      });
      cb.checked = isSelected;
      cb.addEventListener("change", () => {
        if (cb.checked) {
          this.selectedPaths.add(item.file.path);
        } else {
          this.selectedPaths.delete(item.file.path);
        }
        row.toggleClass("is-selected", cb.checked);
        this.updateSummary();
      });

      const badge = row.createSpan({
        text: item.type.toUpperCase(),
        cls: `stonepress-badge stonepress-badge-${item.type}`,
      });
      badge.setAttr("aria-label", item.type);

      const infoEl = row.createDiv({ cls: "stonepress-file-info" });
      const nameEl = infoEl.createSpan({
        text: item.file.name,
        cls: "stonepress-file-name",
      });
      nameEl.setAttr("title", item.file.path);

      const parentPath = getParentDisplayPath(item.file.path);
      if (parentPath) {
        const pathEl = infoEl.createSpan({
          text: parentPath,
          cls: "stonepress-file-path",
        });
        pathEl.setAttr("title", item.file.path);
      }

      if (item.alreadyCompressed) {
        const count = item.historyEntry?.count ?? 1;
        const label = count > 1 ? `Compressed ×${count}` : "Compressed";
        const compressedBadge = row.createSpan({
          text: label,
          cls: "stonepress-compressed-badge",
        });
        const tooltip = buildCompressedTooltip(item);
        compressedBadge.setAttr("title", tooltip);
        compressedBadge.setAttr("aria-label", tooltip);
      }

      row.createSpan({
        text: formatBytes(item.size),
        cls: "stonepress-file-size",
      });
    }

    this.updateSummary();
  }
}
