import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import { testFfmpeg } from "../engines/ffmpeg-engine";
import StonePressPlugin from "../main";
import { ImageEngine, VideoEncoder } from "../types";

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
      .setDesc("Convert images to WebP format and automatically update all links across your vault.")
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
          const res = await testFfmpeg(this.plugin.settings.ffmpegPath);
          btn.setDisabled(false);
          btn.setButtonText("Test FFmpeg");

          if (res.ok) {
            const encText =
              res.availableEncoders.length > 0
                ? res.availableEncoders.join(", ")
                : "none detected";
            new Notice(`${res.version}\nEncoders: ${encText}`, 7000);
          } else {
            new Notice(res.error ?? "FFmpeg check failed.", 7000);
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
      .setDesc("Convert stereo audio recordings to single-channel mono to save space.")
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
