import { App, Modal, Notice, PluginSettingTab, Setting } from "obsidian";
import { formatBytes } from "../constants";
import { testFfmpeg } from "../engines/ffmpeg-engine";
import StonePressPlugin from "../main";
import { BackupManager } from "../managers/backup-manager";
import { ImageEngine, VideoEncoder } from "../types";
import { FfmpegSetupModal } from "../ui/modals/ffmpeg-setup-modal";

class ClearHistoryModal extends Modal {
  constructor(
    app: App,
    private readonly trackedCount: number,
    private readonly onConfirm: () => void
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
    contentEl.addClass("stonepress-modal");

    this.titleEl.setText("Clear compression history");

    const desc = contentEl.createDiv({
      cls: "stonepress-banner stonepress-banner-warning",
    });
    desc.setText(
      `Remove all ${this.trackedCount} tracked ${this.trackedCount === 1 ? "entry" : "entries"} from the compression history index? Your media files and backups will not be modified.`
    );

    const footer = contentEl.createDiv({
      cls: "stonepress-footer stonepress-recompress-footer",
    });
    const btnGroup = footer.createDiv({ cls: "stonepress-footer-buttons" });

    const clearBtn = btnGroup.createEl("button", {
      text: "Clear history",
      cls: "mod-warning",
    });
    clearBtn.addEventListener("click", () => {
      this.close();
      this.onConfirm();
    });

    const cancelBtn = btnGroup.createEl("button", {
      text: "Cancel",
      cls: "mod-cta",
    });
    cancelBtn.addEventListener("click", () => {
      this.close();
    });

    cancelBtn.focus();
  }

  onClose(): void {
    this.modalEl.removeClass(
      "stonepress-modal-container",
      "stonepress-recompress-modal-container"
    );
    this.contentEl.empty();
  }
}

export class StonePressSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private readonly plugin: StonePressPlugin
  ) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    // Images section
    new Setting(containerEl).setName("Images").setHeading();

    new Setting(containerEl)
      .setName("Image engine")
      .setDesc("Use built-in Canvas API for fast image compression or FFmpeg for advanced encoding.")
      .addDropdown((dd) =>
        dd
          .addOption("canvas", "Canvas API (built-in)")
          .addOption("ffmpeg", "FFmpeg")
          .setValue(this.plugin.settings.imageEngine)
          .onChange(async (value) => {
            this.plugin.settings.imageEngine = value as ImageEngine;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Image quality")
      .setDesc("Higher values preserve more detail (0.1 to 1.0).")
      .addSlider((slider) =>
        slider
          .setLimits(0.1, 1.0, 0.05)
          .setValue(this.plugin.settings.imageQuality)
          .onChange(async (value) => {
            this.plugin.settings.imageQuality = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Maximum image width")
      .setDesc("Resize images wider than this value in pixels. Set to 0 to keep original width.")
      .addText((text) =>
        text
          .setPlaceholder("0")
          .setValue(String(this.plugin.settings.imageMaxWidth))
          .onChange(async (value) => {
            const parsed = parseInt(value, 10);
            this.plugin.settings.imageMaxWidth = Number.isNaN(parsed) || parsed < 0 ? 0 : parsed;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Maximum image height")
      .setDesc("Resize images taller than this value in pixels. Set to 0 to keep original height.")
      .addText((text) =>
        text
          .setPlaceholder("0")
          .setValue(String(this.plugin.settings.imageMaxHeight))
          .onChange(async (value) => {
            const parsed = parseInt(value, 10);
            this.plugin.settings.imageMaxHeight = Number.isNaN(parsed) || parsed < 0 ? 0 : parsed;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Convert JPG and PNG to WebP")
      .setDesc(
        "Recommended for PNG screenshots (lossless PNGs rarely shrink without format conversion). Converts JPG and PNG to WebP for much smaller files with minimal quality loss and automatically updates all vault links."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.convertImagesToWebp)
          .onChange(async (value) => {
            this.plugin.settings.convertImagesToWebp = value;
            await this.plugin.saveSettings();
          })
      );

    // Videos section
    new Setting(containerEl).setName("Videos").setHeading();

    new Setting(containerEl)
      .setName("FFmpeg binary path")
      .setDesc("Leave blank to auto-detect FFmpeg from your system PATH.")
      .addText((text) =>
        text
          .setPlaceholder("ffmpeg")
          .setValue(this.plugin.settings.ffmpegPath)
          .onChange(async (value) => {
            this.plugin.settings.ffmpegPath = value.trim();
            await this.plugin.saveSettings();
          })
      )
      .addButton((btn) =>
        btn.setButtonText("Test FFmpeg").onClick(async () => {
          btn.setDisabled(true);
          btn.setButtonText("Testing...");
          const res = await testFfmpeg(
            this.plugin.settings.ffmpegPath,
            this.plugin.settings.vaapiDevice
          );
          btn.setDisabled(false);
          btn.setButtonText("Test FFmpeg");

          if (res.ok) {
            const encText =
              res.availableEncoders.length > 0
                ? res.availableEncoders.join(", ")
                : "none detected";
            const pathLine = res.detectedPath
              ? `\nPath: ${res.detectedPath}`
              : "";
            const vaapiLine = res.vaapiStatus ? `\n${res.vaapiStatus}` : "";
            new Notice(
              `${res.version}${pathLine}\nEncoders: ${encText}${vaapiLine}`,
              7000
            );
          } else {
            new FfmpegSetupModal(
              this.app,
              () => this.plugin.settings.ffmpegPath
            ).open();
          }
        })
      );

    new Setting(containerEl)
      .setName("Video encoder")
      .setDesc("Auto tries available hardware encoders and falls back to CPU (libx264).")
      .addDropdown((dd) =>
        dd
          .addOption("auto", "Auto (hardware with CPU fallback)")
          .addOption("libx264", "CPU (libx264)")
          .addOption("h264_nvenc", "NVIDIA NVENC (h264_nvenc)")
          .addOption("h264_vaapi", "VAAPI (h264_vaapi)")
          .addOption("h264_videotoolbox", "Apple VideoToolbox (h264_videotoolbox)")
          .setValue(this.plugin.settings.videoEncoder)
          .onChange(async (value) => {
            this.plugin.settings.videoEncoder = value as VideoEncoder;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("VAAPI render device")
      .setDesc(
        "Optional Linux DRI render node (such as /dev/dri/renderD128). Leave blank to auto-detect."
      )
      .addText((text) =>
        text
          .setPlaceholder("/dev/dri/renderD128")
          .setValue(this.plugin.settings.vaapiDevice)
          .onChange(async (value) => {
            this.plugin.settings.vaapiDevice = value.trim();
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Video quality (CRF / QP)")
      .setDesc("Lower values mean higher quality and larger files (18 to 40).")
      .addSlider((slider) =>
        slider
          .setLimits(18, 40, 1)
          .setValue(this.plugin.settings.videoQuality)
          .onChange(async (value) => {
            this.plugin.settings.videoQuality = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Video audio bitrate (kbps)")
      .setDesc("AAC audio bitrate used inside compressed videos.")
      .addSlider((slider) =>
        slider
          .setLimits(64, 256, 16)
          .setValue(this.plugin.settings.videoAudioBitrate)
          .onChange(async (value) => {
            this.plugin.settings.videoAudioBitrate = value;
            await this.plugin.saveSettings();
          })
      );

    // Audio section
    new Setting(containerEl).setName("Audio").setHeading();

    new Setting(containerEl)
      .setName("M4A bitrate (kbps)")
      .setDesc("Target AAC bitrate for .m4a files.")
      .addSlider((slider) =>
        slider
          .setLimits(32, 192, 16)
          .setValue(this.plugin.settings.audioBitrateM4a)
          .onChange(async (value) => {
            this.plugin.settings.audioBitrateM4a = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Opus bitrate (kbps)")
      .setDesc("Target Opus bitrate for .opus files.")
      .addSlider((slider) =>
        slider
          .setLimits(16, 128, 8)
          .setValue(this.plugin.settings.audioBitrateOpus)
          .onChange(async (value) => {
            this.plugin.settings.audioBitrateOpus = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("MP3 bitrate (kbps)")
      .setDesc("Target MP3 bitrate for .mp3 and converted .wav files.")
      .addSlider((slider) =>
        slider
          .setLimits(32, 192, 16)
          .setValue(this.plugin.settings.audioBitrateMp3)
          .onChange(async (value) => {
            this.plugin.settings.audioBitrateMp3 = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Downmix audio to mono")
      .setDesc(
        "Convert stereo audio to single-channel mono to save space. Ideal for voice notes and recordings; turn off for stereo music."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.audioMono)
          .onChange(async (value) => {
            this.plugin.settings.audioMono = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Convert WAV to MP3")
      .setDesc("Convert uncompressed .wav files to .mp3 and automatically update vault links.")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.convertWavToMp3)
          .onChange(async (value) => {
            this.plugin.settings.convertWavToMp3 = value;
            await this.plugin.saveSettings();
          })
      );

    // Automation section
    new Setting(containerEl).setName("Automation").setHeading();

    new Setting(containerEl)
      .setName("Auto-compress new media files")
      .setDesc(
        "Automatically compress pasted, dropped, or newly added media files in the background (progress appears in the status bar)."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.autoCompressOnAdd)
          .onChange(async (value) => {
            this.plugin.settings.autoCompressOnAdd = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Auto-compress images")
      .setDesc("Include newly added images when auto-compress is enabled.")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.autoCompressImages)
          .onChange(async (value) => {
            this.plugin.settings.autoCompressImages = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Auto-compress videos")
      .setDesc("Include newly added videos when auto-compress is enabled (requires FFmpeg).")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.autoCompressVideos)
          .onChange(async (value) => {
            this.plugin.settings.autoCompressVideos = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Auto-compress audio")
      .setDesc("Include newly added audio files when auto-compress is enabled (requires FFmpeg).")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.autoCompressAudio)
          .onChange(async (value) => {
            this.plugin.settings.autoCompressAudio = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Settle delay (ms)")
      .setDesc(
        "Wait time before auto-compressing a newly added file so Obsidian can finish writing and indexing links (500 to 5000 ms)."
      )
      .addSlider((slider) =>
        slider
          .setLimits(500, 5000, 250)
          .setValue(
            Math.min(
              5000,
              Math.max(500, this.plugin.settings.autoCompressDelayMs)
            )
          )
          .onChange(async (value) => {
            this.plugin.settings.autoCompressDelayMs = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Show completion notification")
      .setDesc(
        "Display a summary notification when auto-compression finishes. Errors and skipped-PNG tips are still shown when disabled."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.autoCompressShowNotice)
          .onChange(async (value) => {
            this.plugin.settings.autoCompressShowNotice = value;
            await this.plugin.saveSettings();
          })
      );

    // Backup & Safety section
    new Setting(containerEl).setName("Backup and safety").setHeading();

    new Setting(containerEl)
      .setName("Back up originals before replacing")
      .setDesc("Save original files in <backup folder>/<ParentFolder>_Org before compressing.")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.enableBackup)
          .onChange(async (value) => {
            this.plugin.settings.enableBackup = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Backup folder")
      .setDesc("Vault-relative folder where original media backups are stored.")
      .addText((text) =>
        text
          .setPlaceholder(".trash")
          .setValue(this.plugin.settings.backupFolder)
          .onChange(async (value) => {
            this.plugin.settings.backupFolder = value.trim() || ".trash";
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Skip already backed-up files")
      .setDesc("Skip files that already exist in the backup folder with a larger or equal size.")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.skipIfAlreadyBackedUp)
          .onChange(async (value) => {
            this.plugin.settings.skipIfAlreadyBackedUp = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Skip if compressed file is larger")
      .setDesc("Keep the original file whenever compression does not reduce file size.")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.skipIfLarger)
          .onChange(async (value) => {
            this.plugin.settings.skipIfLarger = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Remember compressed files")
      .setDesc(
        "Track compressed files in a lightweight local index so already-compressed files are detected even after backups are removed."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.trackCompressionHistory)
          .onChange(async (value) => {
            this.plugin.settings.trackCompressionHistory = value;
            await this.plugin.saveSettings();
          })
      );

    const historySetting = new Setting(containerEl).setName(
      "Compression history"
    );
    historySetting.settingEl.addClass("stonepress-history-setting");

    const refreshHistoryDesc = (): void => {
      const stats = this.plugin.historyManager.getStats();
      const label = stats.count === 1 ? "tracked file" : "tracked files";
      historySetting.setDesc(
        `${stats.count} ${label} · ${formatBytes(stats.bytes)}`
      );
    };
    refreshHistoryDesc();

    historySetting
      .addButton((btn) =>
        btn.setButtonText("Import from backups").onClick(async () => {
          btn.setDisabled(true);
          btn.setButtonText("Importing...");
          try {
            const backupManager = new BackupManager(
              this.app,
              this.plugin.settings
            );
            const res =
              await this.plugin.historyManager.importFromBackups(backupManager);
            refreshHistoryDesc();
            if (res.imported > 0) {
              const extra =
                res.skipped > 0 ? ` (${res.skipped} already tracked)` : "";
              new Notice(
                `Imported ${res.imported} compressed ${res.imported === 1 ? "file" : "files"} from backups${extra}.`
              );
            } else if (res.skipped > 0) {
              new Notice(
                `All ${res.skipped} backed-up ${res.skipped === 1 ? "file is" : "files are"} already tracked.`
              );
            } else {
              new Notice("No matching compressed files found in backups.");
            }
          } finally {
            btn.setDisabled(false);
            btn.setButtonText("Import from backups");
          }
        })
      )
      .addButton((btn) =>
        btn.setButtonText("Prune missing").onClick(async () => {
          btn.setDisabled(true);
          try {
            const pruned = await this.plugin.historyManager.pruneMissing();
            refreshHistoryDesc();
            if (pruned > 0) {
              new Notice(
                `Removed ${pruned} missing ${pruned === 1 ? "entry" : "entries"} from compression history.`
              );
            } else {
              new Notice("Compression history is already up to date.");
            }
          } finally {
            btn.setDisabled(false);
          }
        })
      )
      .addButton((btn) => {
        btn.setButtonText("Clear history");
        btn.buttonEl.addClass("mod-warning");
        btn.onClick(() => {
          const stats = this.plugin.historyManager.getStats();
          if (stats.count === 0) {
            new Notice("Compression history is already empty.");
            return;
          }
          new ClearHistoryModal(this.app, stats.count, () => {
            void this.plugin.historyManager.clear().then(() => {
              refreshHistoryDesc();
              new Notice("Compression history cleared.");
            });
          }).open();
        });
      });

    new Setting(containerEl)
      .setName("Excluded folders")
      .setDesc("One vault-relative folder path per line to exclude from folder and vault scans.")
      .addTextArea((area) =>
        area
          .setPlaceholder(".trash\nTemplates")
          .setValue(this.plugin.settings.excludeFolders.join("\n"))
          .onChange(async (value) => {
            this.plugin.settings.excludeFolders = value
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter((line) => line.length > 0);
            await this.plugin.saveSettings();
          })
      );
  }
}
