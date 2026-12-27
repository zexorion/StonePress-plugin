import { App, Modal } from "obsidian";
import { BatchProgress } from "../../types";

export class ProgressModal extends Modal {
  private progressBar: HTMLProgressElement | null = null;
  private statusEl: HTMLElement | null = null;
  private percentEl: HTMLElement | null = null;
  private countsEl: HTMLElement | null = null;
  private cancelBtn: HTMLButtonElement | null = null;
  private latestProgress: BatchProgress;
  private cancelling: boolean;

  constructor(
    app: App,
    initialProgress: BatchProgress,
    private readonly onCancel: () => void,
    private readonly onHide?: () => void,
    isCancelling = false
  ) {
    super(app);
    this.latestProgress = { ...initialProgress };
    this.cancelling = isCancelling;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    this.modalEl.addClass(
      "stonepress-modal-container",
      "stonepress-progress-modal-container"
    );
    contentEl.addClass("stonepress-modal", "stonepress-progress-modal");

    this.titleEl.setText("Compressing media");

    const headerRow = contentEl.createDiv({
      cls: "stonepress-progress-header",
    });
    this.statusEl = headerRow.createDiv({
      cls: "stonepress-progress-status",
    });
    this.percentEl = headerRow.createSpan({
      cls: "stonepress-progress-percent",
    });

    this.progressBar = contentEl.createEl("progress", {
      cls: "stonepress-progress-bar",
    });

    this.countsEl = contentEl.createDiv({
      cls: "stonepress-progress-counts",
    });

    const footer = contentEl.createDiv({
      cls: "stonepress-footer stonepress-progress-footer",
    });
    const hint = footer.createSpan({
      text: "Minimizing keeps compression running in the background.",
      cls: "stonepress-summary",
    });
    hint.setAttr("aria-live", "polite");

    const btnGroup = footer.createDiv({ cls: "stonepress-footer-buttons" });

    const minimizeBtn = btnGroup.createEl("button", {
      text: "Minimize",
    });
    minimizeBtn.addEventListener("click", () => {
      this.close();
    });

    this.cancelBtn = btnGroup.createEl("button", {
      text: "Cancel",
      cls: "mod-warning",
    });
    this.cancelBtn.addEventListener("click", () => {
      this.cancelling = true;
      this.renderCancelState();
      this.onCancel();
    });

    this.renderProgress();
    this.renderCancelState();
  }

  update(progress: BatchProgress, isCancelling?: boolean): void {
    this.latestProgress = { ...progress };
    if (isCancelling !== undefined) {
      this.cancelling = isCancelling;
    }
    this.renderProgress();
    this.renderCancelState();
  }

  onClose(): void {
    this.modalEl.removeClass(
      "stonepress-modal-container",
      "stonepress-progress-modal-container"
    );
    this.contentEl.empty();
    this.progressBar = null;
    this.statusEl = null;
    this.percentEl = null;
    this.countsEl = null;
    this.cancelBtn = null;
    this.onHide?.();
  }

  private renderProgress(): void {
    if (!this.progressBar || !this.statusEl || !this.countsEl || !this.percentEl) {
      return;
    }

    const { current, total, currentFile, compressed, skipped, failed } =
      this.latestProgress;
    const safeTotal = Math.max(1, total);
    const pct = total > 0 ? Math.min(100, Math.round((current / total) * 100)) : 0;

    this.progressBar.max = safeTotal;
    this.progressBar.value = Math.min(current, safeTotal);

    if (current === 0) {
      this.statusEl.setText(`Preparing ${total} ${total === 1 ? "file" : "files"}...`);
    } else {
      this.statusEl.setText(
        `Processing ${current} of ${total}: ${currentFile}`
      );
    }

    this.percentEl.setText(`${pct}%`);
    this.countsEl.setText(
      `Compressed: ${compressed}  ·  Skipped: ${skipped}  ·  Failed: ${failed}`
    );
  }

  private renderCancelState(): void {
    if (!this.cancelBtn) return;
    if (this.cancelling) {
      this.cancelBtn.disabled = true;
      this.cancelBtn.setText("Cancelling...");
    } else {
      this.cancelBtn.disabled = false;
      this.cancelBtn.setText("Cancel");
    }
  }
}
