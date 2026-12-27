import { StonePressSettings } from "../types";

export interface EngineOutput {
  data: ArrayBuffer;
  targetExtension: string;
}

function toUint8Array(input: ArrayBuffer | Uint8Array): Uint8Array {
  return input instanceof Uint8Array ? input : new Uint8Array(input);
}

function readFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0
  );
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) |
      ((bytes[offset + 1] ?? 0) << 8) |
      ((bytes[offset + 2] ?? 0) << 16) |
      ((bytes[offset + 3] ?? 0) << 24)) >>>
    0
  );
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) |
      ((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0)) >>>
    0
  );
}

/**
 * Detects animated WebP via RIFF/WEBP VP8X animation flag (bit 0x02) or ANIM chunk.
 */
export function isAnimatedWebp(input: ArrayBuffer | Uint8Array): boolean {
  const bytes = toUint8Array(input);
  if (bytes.byteLength < 16) return false;
  if (readFourCC(bytes, 0) !== "RIFF" || readFourCC(bytes, 8) !== "WEBP") {
    return false;
  }

  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const chunkType = readFourCC(bytes, offset);
    const chunkSize = readUint32LE(bytes, offset + 4);
    const payloadStart = offset + 8;

    if (chunkType === "ANIM") {
      return true;
    }

    if (chunkType === "VP8X" && chunkSize >= 10 && payloadStart < bytes.byteLength) {
      const flags = bytes[payloadStart] ?? 0;
      if ((flags & 0x02) !== 0) {
        return true;
      }
    }

    const paddedSize = chunkSize + (chunkSize & 1);
    const nextOffset = payloadStart + paddedSize;
    if (nextOffset <= offset) {
      break;
    }
    offset = nextOffset;
  }

  return false;
}

/**
 * Detects APNG via PNG signature and presence of an `acTL` chunk before `IDAT`.
 */
export function isApng(input: ArrayBuffer | Uint8Array): boolean {
  const bytes = toUint8Array(input);
  if (bytes.byteLength < 20) return false;

  // Standard 8-byte PNG signature: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d ||
    bytes[5] !== 0x0a ||
    bytes[6] !== 0x1a ||
    bytes[7] !== 0x0a
  ) {
    return false;
  }

  let offset = 8;
  while (offset + 8 <= bytes.byteLength) {
    const length = readUint32BE(bytes, offset);
    const chunkType = readFourCC(bytes, offset + 4);

    if (chunkType === "acTL") {
      return true;
    }
    if (chunkType === "IDAT" || chunkType === "IEND") {
      return false;
    }

    const nextOffset = offset + 12 + length;
    if (nextOffset <= offset) {
      break;
    }
    offset = nextOffset;
  }

  return false;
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
