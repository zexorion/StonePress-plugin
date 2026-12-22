import { App, Modal } from "obsidian";
import { BatchProgress } from "../../types";

export class ProgressModal extends Modal {
  private progressBar!: HTMLProgressElement;
  private statusEl!: HTMLElement;
  private countsEl!: HTMLElement;
  private cancelBtn!: HTMLButtonElement;

  constructor(
    app: App,
    private readonly total: number,
    private readonly onCancel: () => void
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("stonepress-progress-modal");

    this.titleEl.setText("Compressing media");

    this.statusEl = contentEl.createDiv({
      text: `Preparing ${this.total} file(s)...`,
      cls: "stonepress-progress-status",
    });

    this.progressBar = contentEl.createEl("progress", {
      cls: "stonepress-progress-bar",
    });
    this.progressBar.max = Math.max(1, this.total);
    this.progressBar.value = 0;

    this.countsEl = contentEl.createDiv({
      text: "Compressed: 0 | Skipped: 0 | Failed: 0",
      cls: "stonepress-progress-counts",
    });

    const footer = contentEl.createDiv({ cls: "stonepress-footer" });
    this.cancelBtn = footer.createEl("button", {
      text: "Cancel",
      cls: "mod-warning",
    });
    this.cancelBtn.addEventListener("click", () => {
      this.cancelBtn.disabled = true;
      this.cancelBtn.setText("Cancelling...");
      this.onCancel();
    });
  }

  update(progress: BatchProgress): void {
    if (!this.progressBar) return;
    this.progressBar.max = Math.max(1, progress.total);
    this.progressBar.value = progress.current;
    this.statusEl.setText(
      `Processing ${progress.current} of ${progress.total}: ${progress.currentFile}`
    );
    this.countsEl.setText(
      `Compressed: ${progress.compressed} | Skipped: ${progress.skipped} | Failed: ${progress.failed}`
    );
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
