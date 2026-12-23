<p align="center">
  <img src="assets/StonePress-logo.png" width="550" alt="StonePress Logo">
</p>

<p align="center">
  <img src="https://img.shields.io/github/v/release/zexorion/StonePress-plugin?label=Release&color=483699&style=flat-square" alt="Release">
  <img src="https://img.shields.io/github/stars/zexorion/StonePress-plugin?style=flat-square&color=EBCB8B" alt="Stars">
  <a href="https://community.obsidian.md/plugins/stonepress"><img src="https://img.shields.io/badge/dynamic/json?logo=obsidian&color=483699&label=downloads&query=$[%22stonepress%22].downloads&url=https://raw.githubusercontent.com/obsidianmd/obsidian-releases/master/community-plugin-stats.json&style=flat-square" alt="Downloads"></a>
  <img src="https://img.shields.io/github/license/zexorion/StonePress-plugin?style=flat-square&color=81A1C1" alt="License">
  <img src="https://img.shields.io/badge/platform-desktop-informational?style=flat-square" alt="Platform">
</p>

StonePress compresses images, videos, and audio directly inside your Obsidian vault with smart skip, safe backups, hardware-accelerated video encoding, and automatic link updates.

## <img src="assets/bonefire.gif" width="40"> Installation

**From Community Plugins (recommended)**

1. Open Obsidian's **Settings → Community plugins**.
2. Make sure **Restricted mode** is turned off.
3. Click **Browse** and search for ["StonePress"](https://community.obsidian.md/plugins/stonepress).
4. Click **Install**, then **Enable** the plugin.

**Manual installation**

1. Download `main.js`, `manifest.json`, and `styles.css` from the [latest release](https://github.com/zexorion/StonePress-plugin/releases/latest).
2. Create a folder named `stonepress` inside your vault's `.obsidian/plugins/` directory.
3. Copy the three downloaded files into that folder.
4. Reload Obsidian and enable StonePress from **Settings → Community plugins**.

<p align="center">
  <img src="https://img.shields.io/github/downloads/zexorion/StonePress-plugin/total?style=flat-square&color=A3BE8C&label=manual%20downloads" alt="Manual Downloads">
</p>

## <img src="assets/bonefire.gif" width="40"> Features

**Flexible Compression Scopes**
Compress media from the active note (both `![[embed]]` wikilinks and `![](...)` Markdown embeds), a specific folder, a single file via right-click in the File Explorer, or your entire vault in one batch.

**Dual Compression Engine**
- **Images (`jpg`, `jpeg`, `png`, `webp`)** — fast, zero-dependency Canvas API by default or local FFmpeg, with optional max width/height resizing and JPG/PNG to WebP conversion.
- **Videos (`mp4`, `mov`, `mkv`, `webm`)** — local FFmpeg with automatic hardware encoder detection (`h264_nvenc`, `h264_videotoolbox`, `h264_vaapi`) and safe fallback to CPU (`libx264`).
- **Audio (`m4a`, `opus`, `mp3`, `wav`)** — per-format bitrates, optional mono downmix, and optional `.wav` to `.mp3` conversion.

**Smart Skip & Safe Backups**
Originals are backed up to `.trash/<ParentFolder>_Org` before replacement. Already-compressed files are skipped automatically, and files are never replaced if compression produces a larger result.

**Automatic Link Updates**
When converting formats (such as `PNG/JPG → WebP` or `WAV → MP3`), StonePress uses Obsidian's File Manager to update every embed and link across your vault automatically.

**Live Progress & Cancellation**
Select exactly which files or media types to compress in a unified selection modal, monitor progress in real time, and cancel a batch at any point.

## <img src="assets/bonefire.gif" width="40"> Requirements

- **Images (Canvas API)** — works out of the box with no external dependencies.
- **Videos, Audio, and FFmpeg image mode** — requires [FFmpeg](https://ffmpeg.org/) installed on your system (auto-detected from `PATH` or configured in **Settings → StonePress → FFmpeg binary path**).

## <img src="assets/bonefire.gif" width="40"> Configuration

- **Image Engine & Quality** — switch between Canvas API and FFmpeg, adjust quality, set max dimensions, or enable automatic WebP conversion.
- **Video Encoder & CRF** — choose `Auto` to prefer available hardware acceleration with automatic fallback to `libx264`, or pick an encoder manually and verify it with **Test FFmpeg**.
- **Audio Bitrates** — customize bitrates per format, toggle mono downmix, and control `.wav` to `.mp3` conversion.
- **Backup & Exclusions** — configure the backup folder, toggle smart skip, and exclude specific vault folders from scans.

## <img src="assets/bonefire.gif" width="40"> Hotkeys

Configure these under **Settings → Hotkeys**:

- **Compress media in active note** — scan and compress all media embedded in the current note.
- **Compress media in current folder** — scan and compress media in the active note's folder.
- **Compress media in vault** — batch-compress media across the entire vault.

You can also right-click any folder or supported media file in the File Explorer to compress it directly.

## <img src="assets/bonefire.gif" width="40"> Safety & Privacy

- **100% Local** — all compression runs locally on your machine using the built-in Canvas API or your local FFmpeg binary. No files or data are ever uploaded.
- **Non-destructive by default** — originals are preserved in your configured backup directory (`.trash/<ParentFolder>_Org`) so you can restore any file at any time.

## <img src="assets/bonefire.gif" width="40"> License

Distributed under the **MIT License**. See [`LICENSE`](LICENSE) for more information.

---

<p align="center">
  Created with 🤍 by <b><a href="https://github.com/zexorion">𝐚𝐛𝐝𝐨𝐮 | 𝐳𝐞𝐱</a></b>
</p>
