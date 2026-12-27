import * as fs from "fs";
import * as os from "os";
import { App, Modal, Notice } from "obsidian";
import { testFfmpeg } from "../../engines/ffmpeg-engine";

interface NodeFsSync {
  readFileSync(filePath: string, encoding: "utf8"): string;
}

interface NodeOsPlatform {
  platform(): string;
}

const nodeFsSync = fs as unknown as NodeFsSync;
const nodeOsPlatform = os as unknown as NodeOsPlatform;

export interface FfmpegInstallGuide {
  platformLabel: string;
  command: string;
  note: string;
}

function parseDistroTokens(osReleaseText: string): Set<string> {
  const tokens = new Set<string>();
  const trimmed = osReleaseText.trim();
  if (!trimmed) return tokens;

  const lines = trimmed.split(/\r?\n/);
  let foundKeyValue = false;

  for (const line of lines) {
    const match = /^(?:ID|ID_LIKE)\s*=\s*(.+)$/i.exec(line.trim());
    if (match) {
      foundKeyValue = true;
      const rawValue = match[1].replace(/^["']|["']$/g, "").toLowerCase();
      for (const part of rawValue.split(/[\s,;]+/)) {
        if (part) tokens.add(part);
      }
    }
  }

  if (!foundKeyValue) {
    for (const part of trimmed.toLowerCase().split(/[\s,;=]+/)) {
      const cleaned = part.replace(/^["']|["']$/g, "");
      if (cleaned) tokens.add(cleaned);
    }
  }

  return tokens;
}

function hasAnyToken(tokens: Set<string>, candidates: string[]): boolean {
  return candidates.some((c) => tokens.has(c));
}

function readLocalLinuxOsRelease(): string {
  try {
    return nodeFsSync.readFileSync("/etc/os-release", "utf8");
  } catch {
    return "";
  }
}

export function detectInstallGuide(
  platform?: string,
  distroInfo?: string
): FfmpegInstallGuide {
  const targetPlatform = platform ?? nodeOsPlatform.platform();

  if (targetPlatform === "win32") {
    return {
      platformLabel: "Windows",
      command: "winget install Gyan.FFmpeg",
      note: "Run this in PowerShell or Command Prompt, then click Re-check FFmpeg (or restart Obsidian).",
    };
  }

  if (targetPlatform === "darwin") {
    return {
      platformLabel: "macOS",
      command: "brew install ffmpeg",
      note: "Run this in Terminal (requires Homebrew from brew.sh), then click Re-check FFmpeg.",
    };
  }

  if (targetPlatform === "linux") {
    const rawDistro =
      distroInfo !== undefined ? distroInfo : readLocalLinuxOsRelease();
    const tokens = parseDistroTokens(rawDistro);

    if (
      hasAnyToken(tokens, [
        "arch",
        "manjaro",
        "endeavouros",
        "cachyos",
        "garuda",
        "artix",
        "steamos",
      ])
    ) {
      return {
        platformLabel: "Linux (Arch-based)",
        command: "sudo pacman -S ffmpeg",
        note: "Run this in your terminal, then click Re-check FFmpeg.",
      };
    }

    if (
      hasAnyToken(tokens, [
        "debian",
        "ubuntu",
        "linuxmint",
        "mint",
        "pop",
        "elementary",
        "zorin",
        "kali",
        "raspbian",
      ])
    ) {
      return {
        platformLabel: "Linux (Debian / Ubuntu)",
        command: "sudo apt install ffmpeg",
        note: "Run this in your terminal, then click Re-check FFmpeg.",
      };
    }

    if (
      hasAnyToken(tokens, [
        "fedora",
        "rhel",
        "rocky",
        "almalinux",
        "alma",
        "centos",
        "nobara",
        "bazzite",
      ])
    ) {
      return {
        platformLabel: "Linux (Fedora / RHEL)",
        command: "sudo dnf install ffmpeg",
        note: "Run this in your terminal, then click Re-check FFmpeg.",
      };
    }

    if (
      hasAnyToken(tokens, [
        "opensuse",
        "opensuse-tumbleweed",
        "opensuse-leap",
        "suse",
        "sles",
      ])
    ) {
      return {
        platformLabel: "Linux (openSUSE)",
        command: "sudo zypper install ffmpeg",
        note: "Run this in your terminal, then click Re-check FFmpeg.",
      };
    }

    return {
      platformLabel: "Linux",
      command:
        "sudo apt install ffmpeg     # Debian / Ubuntu\nsudo pacman -S ffmpeg       # Arch\nsudo dnf install ffmpeg     # Fedora",
      note: "Install FFmpeg using your distribution's package manager, then click Re-check FFmpeg.",
    };
  }

  return {
    platformLabel: targetPlatform,
    command: "ffmpeg",
    note: "Install FFmpeg from ffmpeg.org or your system package manager, then click Re-check FFmpeg.",
  };
}

export class FfmpegSetupModal extends Modal {
  private readonly guide: FfmpegInstallGuide;
  private statusEl: HTMLElement | null = null;
  private copyResetTimer: number | null = null;

  constructor(
    app: App,
    private readonly ffmpegPath: string | (() => string),
    private readonly onResolved?: () => void,
    guideOverride?: FfmpegInstallGuide
  ) {
    super(app);
    this.guide = guideOverride ?? detectInstallGuide();
  }

  private resolveCurrentPath(): string {
    return typeof this.ffmpegPath === "function"
      ? this.ffmpegPath()
      : this.ffmpegPath;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    this.modalEl.addClass(
      "stonepress-modal-container",
      "stonepress-setup-modal-container"
    );
    contentEl.addClass("stonepress-modal", "stonepress-setup-modal");

    this.titleEl.setText("FFmpeg not found");

    const banner = contentEl.createDiv({
      cls: "stonepress-banner stonepress-banner-info",
    });
    banner.setText(
      "FFmpeg is needed to compress videos, audio files, or images with the FFmpeg engine. Built-in Canvas image compression still works without it."
    );

    const section = contentEl.createDiv({
      cls: "stonepress-command-section",
    });
    section.createDiv({
      text: `Install FFmpeg for ${this.guide.platformLabel}`,
      cls: "stonepress-command-label",
    });

    const commandBox = section.createDiv({ cls: "stonepress-command-box" });
    const pre = commandBox.createEl("pre", { cls: "stonepress-command-code" });
    pre.createEl("code", { text: this.guide.command });

    const copyBtn = commandBox.createEl("button", {
      text: "Copy",
      cls: "stonepress-copy-btn",
    });
    copyBtn.addEventListener("click", () => {
      void this.copyCommand(copyBtn);
    });

    section.createDiv({
      text: this.guide.note,
      cls: "stonepress-command-note",
    });

    this.statusEl = contentEl.createDiv({
      cls: "stonepress-setup-status is-hidden",
    });

    const footer = contentEl.createDiv({
      cls: "stonepress-footer stonepress-recompress-footer",
    });
    const btnGroup = footer.createDiv({ cls: "stonepress-footer-buttons" });

    const closeBtn = btnGroup.createEl("button", { text: "Close" });
    closeBtn.addEventListener("click", () => this.close());

    const recheckBtn = btnGroup.createEl("button", {
      text: "Re-check FFmpeg",
      cls: "mod-cta",
    });
    recheckBtn.addEventListener("click", () => {
      void this.handleRecheck(recheckBtn);
    });
  }

  onClose(): void {
    if (this.copyResetTimer !== null) {
      window.clearTimeout(this.copyResetTimer);
      this.copyResetTimer = null;
    }
    this.modalEl.removeClass(
      "stonepress-modal-container",
      "stonepress-setup-modal-container"
    );
    this.contentEl.empty();
    this.statusEl = null;
  }

  private async copyCommand(copyBtn: HTMLButtonElement): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.guide.command);
      copyBtn.setText("Copied!");
      copyBtn.addClass("is-copied");
      if (this.copyResetTimer !== null) {
        window.clearTimeout(this.copyResetTimer);
      }
      this.copyResetTimer = window.setTimeout(() => {
        copyBtn.setText("Copy");
        copyBtn.removeClass("is-copied");
        this.copyResetTimer = null;
      }, 2000);
    } catch {
      new Notice("Could not copy command to clipboard.");
    }
  }

  private async handleRecheck(recheckBtn: HTMLButtonElement): Promise<void> {
    recheckBtn.disabled = true;
    recheckBtn.setText("Checking...");
    this.statusEl?.addClass("is-hidden");

    try {
      const res = await testFfmpeg(this.resolveCurrentPath());
      if (res.ok) {
        const label = res.version ?? res.detectedPath ?? "ready";
        new Notice(`FFmpeg detected: ${label}`, 5000);
        this.close();
        this.onResolved?.();
        return;
      }

      if (this.statusEl) {
        this.statusEl.setText(
          res.error ??
            "FFmpeg is still not found. Make sure installation completed and try again, or set a custom path in settings."
        );
        this.statusEl.removeClass("is-hidden");
      }
    } finally {
      recheckBtn.disabled = false;
      recheckBtn.setText("Re-check FFmpeg");
    }
  }
}
