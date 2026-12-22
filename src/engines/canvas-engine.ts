import { StonePressSettings } from "../types";

export interface EngineOutput {
  data: ArrayBuffer;
  targetExtension: string;
}

function getMimeType(ext: string): string {
  switch (ext.toLowerCase()) {
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "png":
      return "image/png";
    case "webp":
      return "image/webp";
    default:
      return "image/jpeg";
  }
}

export async function compressImageWithCanvas(
  inputBytes: ArrayBuffer,
  sourceExtension: string,
  settings: StonePressSettings
): Promise<EngineOutput> {
  const srcExt = sourceExtension.toLowerCase();
  const shouldConvertWebp =
    settings.convertImagesToWebp &&
    (srcExt === "jpg" || srcExt === "jpeg" || srcExt === "png");
  const targetExtension = shouldConvertWebp ? "webp" : srcExt;
  const outputMime = getMimeType(targetExtension);

  const blob = new Blob([inputBytes], { type: getMimeType(srcExt) });
  const bitmap = await createImageBitmap(blob);

  try {
    let targetWidth = bitmap.width;
    let targetHeight = bitmap.height;

    const maxW = settings.imageMaxWidth > 0 ? settings.imageMaxWidth : Infinity;
    const maxH = settings.imageMaxHeight > 0 ? settings.imageMaxHeight : Infinity;

    if (targetWidth > maxW || targetHeight > maxH) {
      const scale = Math.min(maxW / targetWidth, maxH / targetHeight);
      targetWidth = Math.max(1, Math.round(targetWidth * scale));
      targetHeight = Math.max(1, Math.round(targetHeight * scale));
    }

    const canvas = createEl("canvas");
    canvas.width = targetWidth;
    canvas.height = targetHeight;

    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Could not initialize 2D canvas context.");
    }

    ctx.drawImage(bitmap, 0, 0, targetWidth, targetHeight);

    const quality = Math.min(1, Math.max(0.1, settings.imageQuality));
    const outputBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, outputMime, quality);
    });

    if (!outputBlob) {
      throw new Error(`Canvas encoding failed for ${outputMime}.`);
    }

    const data = await outputBlob.arrayBuffer();
    return { data, targetExtension };
  } finally {
    bitmap.close();
  }
}
