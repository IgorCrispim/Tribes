import { fileTypeFromBuffer } from "file-type";
import sharp from "sharp";

export const MAX_IMAGE_SIZE = 5 * 1024 * 1024;
export const MAX_IMAGE_DATA_URL_SIZE = Math.ceil(MAX_IMAGE_SIZE / 3) * 4 + 64 * 1024;

const ACCEPTED_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_IMAGE_DIMENSION = 4096;
const MAX_IMAGE_PIXELS = 16_777_216;
const MAX_ACTIVE_IMAGE_DECODES = 2;
const MAX_QUEUED_IMAGE_DECODES = 4;
let activeImageDecodes = 0;
const imageDecodeQueue = [];
sharp.concurrency(2);

function invalid(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

function acquireDecodeSlot() {
  if (activeImageDecodes < MAX_ACTIVE_IMAGE_DECODES) {
    activeImageDecodes += 1;
    return Promise.resolve(releaseDecodeSlot);
  }
  if (imageDecodeQueue.length >= MAX_QUEUED_IMAGE_DECODES) {
    const error = new Error("Validação de imagens ocupada; tente novamente.");
    error.statusCode = 503;
    return Promise.reject(error);
  }
  return new Promise(resolve => imageDecodeQueue.push(resolve));
}

function releaseDecodeSlot() {
  const next = imageDecodeQueue.shift();
  if (next) next(releaseDecodeSlot);
  else activeImageDecodes -= 1;
}

export async function parseImage(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw invalid("Imagem inválida.");
  const match = value.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]*={0,2})$/);
  if (!match) throw invalid("A imagem deve estar no formato JPEG, PNG ou WebP.");

  const data = Buffer.from(match[2], "base64");
  if (data.length === 0 || data.length > MAX_IMAGE_SIZE || data.toString("base64") !== match[2]) {
    throw invalid("A imagem deve ter no máximo 5 MB.");
  }
  const detected = await fileTypeFromBuffer(data);
  const declaredMimeType = `image/${match[1]}`;
  if (!detected || !ACCEPTED_MIME_TYPES.has(detected.mime) || detected.mime !== declaredMimeType) {
    throw invalid("O conteúdo do arquivo não corresponde a uma imagem JPEG, PNG ou WebP válida.");
  }

  const release = await acquireDecodeSlot();
  try {
    const input = sharp(data, {
      failOn: "warning",
      limitInputPixels: MAX_IMAGE_PIXELS,
      sequentialRead: true,
      animated: false,
    });
    const metadata = await input.metadata();
    if (!metadata.width || !metadata.height || metadata.pages > 1 ||
        metadata.width > MAX_IMAGE_DIMENSION || metadata.height > MAX_IMAGE_DIMENSION ||
        metadata.width * metadata.height > MAX_IMAGE_PIXELS) {
      throw invalid("A imagem possui dimensões inválidas ou excede o limite de 4096 × 4096 pixels.");
    }

    // Full decode and re-encode rejects truncated/corrupt data and strips EXIF,
    // GPS, comments and other source metadata from all new uploads.
    const pipeline = input.rotate();
    if (detected.mime === "image/jpeg") pipeline.jpeg({ quality: 90, mozjpeg: true });
    else if (detected.mime === "image/webp") pipeline.webp({ quality: 90 });
    else pipeline.png({ compressionLevel: 9 });
    const { data: safeData, info } = await pipeline.toBuffer({ resolveWithObject: true });
    if (safeData.length > MAX_IMAGE_SIZE) throw invalid("A imagem reencodificada excede o limite de 5 MB.");
    return { data: safeData, mimeType: detected.mime, width: info.width, height: info.height };
  } catch (error) {
    if (error.statusCode) throw error;
    throw invalid("A imagem está corrompida, truncada ou não pode ser decodificada.");
  } finally {
    release();
  }
}
