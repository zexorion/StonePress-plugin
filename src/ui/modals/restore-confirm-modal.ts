import { App, Modal, TFile } from "obsidian";
import { formatBytes } from "../../constants";
import { BackupMatch } from "../../managers/backup-manager";

export type RestoreConfirmReason = "modified" | "legacy";

export class RestoreConfirmModal extends Modal {
  private resolved = false;

  constructor(
    app: App,
    private readonly file: TFile,
    private readonly backup: BackupMatch,
    private readonly onDecision: (shouldRestore: boolean) => void,
    private readonly reason: RestoreConfirmReason = "modified"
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

    this.titleEl.setText(
      this.reason === "modified"
        ? "File modified since compression"
        : "Confirm restore from backup"
    );

    const banner = contentEl.createDiv({
      cls: "stonepress-banner stonepress-banner-warning",
    });
    banner.setText(
      this.reason === "modified"
        ? "This file was modified after it was compressed. Restoring from backup will overwrite your recent changes. The backup file itself will remain intact."
        : "No compression history entry exists for this file (or the backup was found in a legacy folder). Confirm that you want to replace this file with the backup below."
    );

    const card = contentEl.createDiv({ cls: "stonepress-meta-card" });
    this.addMetaRow(card, "File", this.file.name);
    this.addMetaRow(card, "Path", this.file.path);
    this.addMetaRow(card, "Current size", formatBytes(this.file.stat.size));
    this.addMetaRow(card, "Backup path", this.backup.backupPath);
    this.addMetaRow(card, "Backup size", formatBytes(this.backup.backupSize));

    const footer = contentEl.createDiv({
      cls: "stonepress-footer stonepress-recompress-footer",
    });
    const btnGroup = footer.createDiv({ cls: "stonepress-footer-buttons" });

    const restoreBtn = btnGroup.createEl("button", {
      text: "Restore anyway",
      cls: "mod-warning",
    });
    restoreBtn.addEventListener("click", () => {
      this.resolved = true;
      this.close();
      this.onDecision(true);
    });

    const cancelBtn = btnGroup.createEl("button", {
      text: "Cancel",
      cls: "mod-cta",
    });
    cancelBtn.addEventListener("click", () => {
      this.resolved = true;
      this.close();
      this.onDecision(false);
    });

    cancelBtn.focus();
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
    value: string
  ): void {
    container.createDiv({
      text: label,
      cls: "stonepress-meta-label",
    });
    container.createDiv({
      text: value,
      cls: "stonepress-meta-value",
    });
  }
}
