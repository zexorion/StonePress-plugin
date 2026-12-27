import { App, Modal } from "obsidian";
import { formatBytes } from "../../constants";
import { MediaItem } from "../../types";

function formatTimestamp(iso: string): string {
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

export class RecompressModal extends Modal {
  private resolved = false;

  constructor(
    app: App,
    private readonly item: MediaItem,
    private readonly onDecision: (shouldRecompress: boolean) => void
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    this.modalEl.addClass(
      "stonepress-modal-container",
      "stonepress-recompress-modal-container"
    );
    contentEl.addClass("stonepress-modal", "stonepress-recompress-modal");

    this.titleEl.setText("File already compressed");

    const banner = contentEl.createDiv({
      cls: "stonepress-banner stonepress-banner-warning",
    });
    banner.setText(
      "This file was already compressed. Re-compressing it may reduce quality further, though your original backup will be preserved."
    );

    const card = contentEl.createDiv({ cls: "stonepress-meta-card" });

    this.addMetaRow(card, "File", this.item.file.name);
    this.addMetaRow(card, "Path", this.item.file.path);

    const entry = this.item.historyEntry;
    const sizeText = entry
      ? `${formatBytes(this.item.size)} (original: ${formatBytes(entry.originalBytes)})`
      : formatBytes(this.item.size);
    this.addMetaRow(card, "Size", sizeText);

    if (entry) {
      this.addMetaRow(card, "Last compressed", formatTimestamp(entry.compressedAt));
      this.addMetaRow(card, "Previous settings", entry.preset, true);
      this.addMetaRow(
        card,
        "Times compressed",
        `${entry.count} ${entry.count === 1 ? "time" : "times"}`
      );
    } else if (this.item.compressedSource === "backup") {
      this.addMetaRow(
        card,
        "Detection",
        "Detected via existing backup in backup folder"
      );
    }

    const footer = contentEl.createDiv({
      cls: "stonepress-footer stonepress-recompress-footer",
    });
    const btnGroup = footer.createDiv({ cls: "stonepress-footer-buttons" });

    const recompressBtn = btnGroup.createEl("button", {
      text: "Re-compress anyway",
      cls: "mod-warning",
    });
    recompressBtn.addEventListener("click", () => {
      this.resolved = true;
      this.close();
      this.onDecision(true);
    });

    const skipBtn = btnGroup.createEl("button", {
      text: "Skip",
      cls: "mod-cta",
    });
    skipBtn.addEventListener("click", () => {
      this.resolved = true;
      this.close();
      this.onDecision(false);
    });

    skipBtn.focus();
  }

  onClose(): void {
    this.modalEl.removeClass(
      "stonepress-modal-container",
      "stonepress-recompress-modal-container"
    );
    this.contentEl.empty();
    if (!this.resolved) {
      this.onDecision(false);
    }
  }

  private addMetaRow(
    container: HTMLElement,
    label: string,
    value: string,
    isCode = false
  ): void {
    container.createDiv({
      text: label,
      cls: "stonepress-meta-label",
    });
    const valueEl = container.createDiv({ cls: "stonepress-meta-value" });
    if (isCode) {
      valueEl.createEl("code", {
        text: value,
        cls: "stonepress-preset-pill",
      });
    } else {
      valueEl.setText(value);
    }
  }
}
