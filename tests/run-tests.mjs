import { spawnSync } from "child_process";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const outDir = path.join(repoRoot, ".test-dist");
const entryFile = path.join(outDir, "entry.ts");
const bundleFile = path.join(outDir, "bundle.cjs");

fs.mkdirSync(outDir, { recursive: true });

fs.writeFileSync(
  entryFile,
  `
export * as obsidian from "obsidian";
export { DEFAULT_SETTINGS, buildCompressionPreset, formatBytes, getMediaType } from "../src/constants";
export { isAnimatedWebp, isApng } from "../src/engines/canvas-engine";
export {
  buildVideoFfmpegArgs,
  buildWebmVideoArgs,
  compressWithFfmpeg,
  detectFfmpegBinary,
  getCandidateFfmpegPaths,
  getVideoEncodersToTry,
  mapWebmVp9Crf,
  resolveVaapiDevice,
  testFfmpeg,
} from "../src/engines/ffmpeg-engine";
export {
  BackupManager,
  atomicReplaceDiskFile,
  atomicWriteBufferToDisk,
  buildBackupFolderLabel,
} from "../src/managers/backup-manager";
export { HistoryManager } from "../src/managers/history-manager";
export {
  flushOpenMarkdownEditors,
  renameFileAndSyncOpenEditors,
} from "../src/managers/link-sync";
export { CompressionManager } from "../src/managers/compression-manager";
export { SelectionModal } from "../src/ui/modals/selection-modal";
export { RecompressModal } from "../src/ui/modals/recompress-modal";
export { RestoreConfirmModal } from "../src/ui/modals/restore-confirm-modal";
export { ProgressModal } from "../src/ui/modals/progress-modal";
export { FfmpegSetupModal, detectInstallGuide } from "../src/ui/modals/ffmpeg-setup-modal";
export { default as StonePressPlugin } from "../src/main";
`
);

try {
  await esbuild.build({
    entryPoints: [entryFile],
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node20",
    outfile: bundleFile,
    external: ["child_process", "crypto", "fs", "fs/promises", "os", "path"],
    alias: {
      obsidian: path.join(__dirname, "obsidian-mock.cjs"),
    },
  });

  const testFiles = fs
    .readdirSync(__dirname)
    .filter((f) => f.endsWith(".test.mjs"))
    .sort()
    .map((f) => path.join(__dirname, f));

  const res = spawnSync(process.execPath, ["--test", ...testFiles], {
    stdio: "inherit",
    cwd: repoRoot,
  });

  process.exitCode = res.status ?? 1;
} finally {
  fs.rmSync(outDir, { recursive: true, force: true });
}
