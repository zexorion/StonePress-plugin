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

StonePress is an all-in-one local media compressor for Obsidian — shrink **images, videos, and audio / voice notes** right inside your vault without losing originals, breaking links, or uploading a single byte.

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

## <img src="assets/bonefire.gif" width="40"> Features

**All-in-One Local Media Compression**
- **Images (`jpg`, `jpeg`, `png`, `webp`)** — built-in zero-dependency Canvas API or local FFmpeg, with optional max width/height resizing, JPG/PNG → WebP conversion, and automatic protection that skips animated WebP and APNG files so animations stay intact.
- **Videos (`mp4`, `mov`, `mkv`, `webm`)** — local FFmpeg with hardware acceleration (`h264_nvenc`, `h264_videotoolbox`, `h264_vaapi` with automatic `/dev/dri/renderD*` detection), CPU `libx264` encoding, and native VP9 + Opus encoding for `.webm`.
- **Audio & Voice Notes (`m4a`, `opus`, `mp3`, `wav`)** — per-format bitrates, optional mono downmix (great for voice recordings), and optional `.wav` → `.mp3` conversion.

**Safe by Design (Zero Data Loss)**
- **Collision-Safe Backups** — originals are backed up before replacement using path-safe folder labels (`.trash/__root_Org` for vault-root files, `.trash/<Folder>_Org`, or `.trash/<Parent__Child>_Org`), preserving your true pre-first-compression original even across re-compressions.
- **One-Click Restore** — restore any backed-up file directly from the File Explorer right-click menu or Command Palette, automatically reversing format conversions (`WebP → PNG/JPG`, `MP3 → WAV`) and updating vault links, with a safety prompt if the file was edited after compression.
- **Atomic Replacement & Skip-if-Larger** — files are written via sibling temp files and atomic renames (with rollback on rename failure), and originals are kept whenever compression does not reduce size.

**Smart Compression History**
- Tracks compressed files in a lightweight local index (`.obsidian/plugins/stonepress/compressed-index.json`), so already-compressed files are still recognized even after you empty `.trash`.
- Follows renamed or moved files via content hashing, detects external edits as new files, and guards against accidental double-compression with a dedicated re-compression confirmation modal and default-unchecked rows in batch selection.
- Manage the index anytime in Settings with **Import from backups**, **Prune missing**, and **Clear history**.

**Smooth, Unobtrusive Workflow**
- **Auto-Compress on Paste/Drop (opt-in)** — optionally compress newly pasted or dropped images, videos, or audio in the background after a configurable settle delay, with status bar progress and an optional completion notification so writing is never interrupted.
- **Single Sequential Background Queue** — minimize the progress window to Obsidian's bottom-right Status Bar, click the Status Bar to re-open live progress anytime, and queue additional files mid-run without spawning parallel FFmpeg jobs.
- **Comfortable Selection UI** — spacious file list with media-type filters that preserve cross-type selections, `Hide already compressed` toggle, `Enter` key confirmation, and automatic link updates across your vault via Obsidian's File Manager.
- **Smart FFmpeg Setup** — auto-detects FFmpeg across common macOS, Windows, and Linux install paths, and displays an OS- and distro-specific install guide with one-click Copy and **Re-check FFmpeg** if FFmpeg is missing.

## <img src="assets/bonefire.gif" width="40"> Requirements

- **Images (Canvas API)** — works out of the box with no external dependencies.
- **Videos, Audio, and FFmpeg image mode** — requires [FFmpeg](https://ffmpeg.org/) installed locally. StonePress auto-detects common install locations (Homebrew, WinGet, Scoop, Chocolatey, `/usr/bin`, `/snap/bin`, `~/.local/bin`) or lets you configure a custom path in **Settings → StonePress → FFmpeg binary path**.

## <img src="assets/bonefire.gif" width="40"> Configuration

- **Images** — choose Canvas API or FFmpeg, set quality and max width/height, or enable JPG/PNG → WebP conversion.
- **Videos** — configure FFmpeg path (with **Test FFmpeg**), encoder (`Auto`, `libx264`, `h264_nvenc`, `h264_vaapi`, `h264_videotoolbox`), optional VAAPI render device, CRF/QP quality, and video audio bitrate.
- **Audio** — set M4A, Opus, and MP3 bitrates, toggle mono downmix for voice notes, and toggle `.wav` → `.mp3` conversion.
- **Automation** — opt in to **Auto-compress new media files**, choose per-type toggles (Images, Videos, Audio), tune the **Settle delay (ms)**, and toggle **Show completion notification**.
- **Backup and safety** — configure the backup folder, skip-if-larger, **Remember compressed files**, history maintenance tools (**Import from backups**, **Prune missing**, **Clear history**), and excluded folders.

## <img src="assets/bonefire.gif" width="40"> Commands & Hotkeys

Configure hotkeys under **Settings → Hotkeys**:

- **Compress media in active note** — scan and compress all media embedded in the current note (`![[embed]]` and `![](...)`).
- **Compress media in current folder** — scan and compress media in the active note's folder.
- **Compress media in vault** — batch-compress media across the entire vault.
- **Restore original media file** — restore the active media file or pick a backed-up media file embedded in the active note.

You can also right-click any folder or supported media file in the File Explorer to compress it directly, or right-click a backed-up media file to **Restore original from backup**.

## <img src="assets/bonefire.gif" width="40"> Safety & Privacy

- **100% Local** — all compression and hashing run locally on your machine via the built-in Canvas API or your local FFmpeg binary. No files or metadata ever leave your device.
- **Non-destructive by default** — originals are preserved in your configured backup directory (`.trash/__root_Org` for vault-root files, `.trash/<Folder>_Org` for folders) and remain intact even after you restore them.

## <img src="assets/bonefire.gif" width="40"> License

Distributed under the **MIT License**. See [`LICENSE`](LICENSE) for more information.

---

<p align="center">
  Created with 🤍 by <b><a href="https://github.com/zexorion">𝐚𝐛𝐝𝐨𝐮 | 𝐳𝐞𝐱</a></b>
</p>
