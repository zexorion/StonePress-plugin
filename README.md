# StonePress

Compress images, videos, and audio directly inside your Obsidian vault with smart skip, safe backups, and automatic link updates.

## Features

- **Three compression scopes:**
  - **Active note:** Parses both `![[embed]]` wikilinks and standard Markdown `![](...)` embeds.
  - **Folder:** Right-click any folder in the File Explorer or run the command for the current folder.
  - **Entire vault:** Batch-compress media across your vault with a live progress modal and cancel button.
  - **Single file:** Right-click any supported image, video, or audio file to compress it directly.
- **Dual compression engine:**
  - **Images (`jpg`, `jpeg`, `png`, `webp`):** Built-in Canvas API (fast, zero dependencies) or FFmpeg, with optional max width/height resizing and optional conversion of JPG/PNG to WebP with automatic vault link updates.
  - **Videos (`mp4`, `mov`, `mkv`, `webm`):** Local FFmpeg with automatic hardware encoder detection (`h264_nvenc`, `h264_videotoolbox`, `h264_vaapi`) and safe fallback to CPU (`libx264`).
  - **Audio (`m4a`, `opus`, `mp3`, `wav`):** Local FFmpeg with per-format bitrates, optional mono downmix, and optional `.wav` to `.mp3` conversion with automatic link updates.
- **Smart skip and safe backups:**
  - Originals are backed up to `.trash/<ParentFolder>_Org` (configurable) before replacement.
  - Files already backed up with a smaller or equal size are skipped automatically.
  - Files are never replaced if compression produces a larger file (configurable).

## Requirements

- **Images (Canvas API):** No external dependencies required.
- **Videos, Audio, and FFmpeg image mode:** Requires [FFmpeg](https://ffmpeg.org/) installed on your system (auto-detected from `PATH` or configured via **Settings -> StonePress -> FFmpeg binary path**).

## Installation

### Manual installation

1. Download `main.js`, `manifest.json`, and `styles.css` from the latest release.
2. Create a folder named `stonepress` inside `<your-vault>/.obsidian/plugins/`.
3. Copy the three files into that folder.
4. Reload Obsidian and enable **StonePress** in **Settings -> Community plugins**.

## Development

```bash
npm install
npm run lint
npm run build
```
