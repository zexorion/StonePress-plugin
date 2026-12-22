import { App, Modal } from "obsidian";
import { formatBytes } from "../../constants";
import { MediaItem, MediaType } from "../../types";

export class SelectionModal extends Modal {
  private readonly selectedPaths = new Set<string>();
  private activeFilter: MediaType | "all" = "all";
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
    for (const item of items) {
      this.selectedPaths.add(item.file.path);
    }
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("stonepress-modal");

    this.titleEl.setText(this.titleText);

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
        this.selectByFilter(f.key);
        this.renderList();
      });
      this.filterButtons.set(f.key, btn);
    }

    // Bulk actions row
    const actionsRow = contentEl.createDiv({ cls: "stonepress-actions-row" });
    const selectAllBtn = actionsRow.createEl("button", { text: "Select all" });
    selectAllBtn.addEventListener("click", () => {
      for (const item of this.getVisibleItems()) {
        this.selectedPaths.add(item.file.path);
      }
      this.renderList();
    });

    const clearBtn = actionsRow.createEl("button", { text: "Clear all" });
    clearBtn.addEventListener("click", () => {
      for (const item of this.getVisibleItems()) {
        this.selectedPaths.delete(item.file.path);
      }
      this.renderList();
    });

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
      this.resolved = true;
      const chosen = this.items.filter((i) =>
        this.selectedPaths.has(i.file.path)
      );
      this.close();
      this.onConfirm(chosen);
    });

    this.renderList();
  }

  onClose(): void {
    this.contentEl.empty();
    if (!this.resolved) {
      this.onConfirm([]);
    }
  }

  private getVisibleItems(): MediaItem[] {
    if (this.activeFilter === "all") return this.items;
    return this.items.filter((i) => i.type === this.activeFilter);
  }

  private selectByFilter(filter: MediaType | "all"): void {
    this.selectedPaths.clear();
    for (const item of this.items) {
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
    const totalBytes = selected.reduce((sum, i) => sum + i.size, 0);
    this.summaryEl.setText(
      `${selected.length} selected (${formatBytes(totalBytes)})`
    );
    this.compressBtn.disabled = selected.length === 0;
  }

  private renderList(): void {
    this.listEl.empty();
    const visible = this.getVisibleItems();

    for (const item of visible) {
      const row = this.listEl.createEl("label", { cls: "stonepress-file-row" });
      const cb = row.createEl("input", { type: "checkbox" });
      cb.checked = this.selectedPaths.has(item.file.path);
      cb.addEventListener("change", () => {
        if (cb.checked) {
          this.selectedPaths.add(item.file.path);
        } else {
          this.selectedPaths.delete(item.file.path);
        }
        this.updateSummary();
      });

      const badge = row.createSpan({
        text: item.type.toUpperCase(),
        cls: `stonepress-badge stonepress-badge-${item.type}`,
      });
      badge.setAttr("aria-label", item.type);

      const nameEl = row.createSpan({
        text: item.file.name,
        cls: "stonepress-file-name",
      });
      nameEl.setAttr("title", item.file.path);

      row.createSpan({
        text: formatBytes(item.size),
        cls: "stonepress-file-size",
      });
    }

    this.updateSummary();
  }
}
