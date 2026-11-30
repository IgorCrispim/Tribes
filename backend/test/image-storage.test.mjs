import test from "node:test";
import assert from "node:assert/strict";
import { MAX_IMAGE_SIZE, parseImage } from "../images.mjs";
import { createObjectStorage, ObjectStorageError } from "../object-storage.mjs";
import sharp from "sharp";

const validPng = await sharp({ create: { width: 1, height: 1, channels: 4, background: "white" } }).png().toBuffer();
const png = validPng.toString("base64");

function insertSyntheticGpsExif(jpeg) {
  const tiff = Buffer.alloc(128);
  tiff.write("II", 0, "ascii");
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8);
  tiff.writeUInt16LE(0x8825, 10);
  tiff.writeUInt16LE(4, 12);
  tiff.writeUInt32LE(1, 14);
  tiff.writeUInt32LE(26, 18);
  tiff.writeUInt32LE(0, 22);
  tiff.writeUInt16LE(4, 26);
  const gpsEntries = [
    [1, 2, 2, Buffer.from([0x4e, 0])],
    [2, 5, 3, 80],
    [3, 2, 2, Buffer.from([0x57, 0])],
    [4, 5, 3, 104],
  ];
  for (let index = 0; index < gpsEntries.length; index += 1) {
    const entry = 28 + index * 12;
    const [tag, type, count, value] = gpsEntries[index];
    tiff.writeUInt16LE(tag, entry);
    tiff.writeUInt16LE(type, entry + 2);
    tiff.writeUInt32LE(count, entry + 4);
    if (Buffer.isBuffer(value)) value.copy(tiff, entry + 8);
    else tiff.writeUInt32LE(value, entry + 8);
  }
  tiff.writeUInt32LE(0, 76);
  for (const [offset, values] of [[80, [51, 30, 0]], [104, [0, 7, 0]]]) {
    values.forEach((numerator, index) => {
      tiff.writeUInt32LE(numerator, offset + index * 8);
      tiff.writeUInt32LE(1, offset + index * 8 + 4);
    });
  }
  const exif = Buffer.concat([Buffer.from("Exif\0\0", "binary"), tiff]);
  const segment = Buffer.alloc(4 + exif.length);
  segment[0] = 0xff;
  segment[1] = 0xe1;
  segment.writeUInt16BE(exif.length + 2, 2);
  exif.copy(segment, 4);
  return Buffer.concat([jpeg.subarray(0, 2), segment, jpeg.subarray(2)]);
}

test("accepts an allowed image based on its actual file signature", async () => {
  const image = await parseImage(`data:image/png;base64,${png}`);
  assert.equal(image.mimeType, "image/png");
  assert.equal(image.width, 1);
  assert.equal(image.height, 1);
  assert.ok(image.data.length > 0);
});

test("rejects declared MIME types that do not match the actual bytes", async () => {
  await assert.rejects(
    parseImage(`data:image/jpeg;base64,${png}`),
    { statusCode: 400 }
  );
  await assert.rejects(parseImage("data:image/png;base64,ZmFrZQ=="), { statusCode: 400 });
});

test("rejects images with excessive pixel dimensions", async () => {
  const oversizedDimensions = Buffer.from(png, "base64");
  oversizedDimensions.writeUInt32BE(5000, 16);
  await assert.rejects(
    parseImage(`data:image/png;base64,${oversizedDimensions.toString("base64")}`),
    { statusCode: 400 }
  );
});

test("fully decodes/re-encodes images, rejects truncated PNGs and strips synthetic GPS EXIF", async () => {
  const truncated = Buffer.from(png, "base64").subarray(0, 33);
  await assert.rejects(parseImage(`data:image/png;base64,${truncated.toString("base64")}`), { statusCode: 400 });

  const jpeg = await sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } }).jpeg().toBuffer();
  const withGps = insertSyntheticGpsExif(jpeg);
  const inputMetadata = await sharp(withGps).metadata();
  assert.ok(inputMetadata.exif?.includes(Buffer.from("Exif\0\0", "binary")));
  assert.ok(inputMetadata.exif?.includes(Buffer.from([0x4e, 0])));
  assert.ok(inputMetadata.exif?.includes(Buffer.from([0x57, 0])));
  const output = await parseImage(`data:image/jpeg;base64,${withGps.toString("base64")}`);
  const outputMetadata = await sharp(output.data).metadata();
  assert.equal(outputMetadata.exif, undefined);
  assert.equal(output.width, 2);
  assert.equal(output.height, 2);
});

test("rejects image data above five MiB", async () => {
  const oversized = Buffer.alloc(MAX_IMAGE_SIZE + 1).toString("base64");
  await assert.rejects(parseImage(`data:image/png;base64,${oversized}`), { statusCode: 400 });
});

test("generates unique server-controlled object keys", () => {
  const storage = createObjectStorage();
  const first = storage.createImageKey("content", "image/png");
  const second = storage.createImageKey("content", "image/png");
  assert.match(first, /^content\/[0-9a-f-]+\.png$/);
  assert.notEqual(first, second);
  assert.throws(() => storage.createImageKey("content", "image/svg+xml"), ObjectStorageError);
});

test("creates a short-lived signed URL without making the object public", async () => {
  const storage = createObjectStorage({
    accountId: "test-account",
    accessKeyId: "test-access-key",
    secretAccessKey: "test-secret-key",
    bucketName: "tribes-media",
    endpoint: "https://example.r2.cloudflarestorage.com",
  });
  const url = new URL(await storage.createReadUrl("content/test.png", "image/png"));
  assert.equal(url.searchParams.get("X-Amz-Expires"), "300");
  assert.ok(url.searchParams.has("X-Amz-Signature"));
  assert.match(url.searchParams.get("X-Amz-Credential"), /\/auto\/s3\/aws4_request$/);
  assert.equal(url.pathname, "/tribes-media/content/test.png");
});

test("reports a real S3 connection failure as a sanitized storage error", async () => {
  const storage = createObjectStorage({
    accountId: "test-account",
    accessKeyId: "test-access-key",
    secretAccessKey: "test-secret-key",
    bucketName: "tribes-media",
    endpoint: "http://127.0.0.1:1",
  });
  await assert.rejects(
    storage.putObject("content/test.png", Buffer.from("data"), "image/png"),
    (error) => error instanceof ObjectStorageError && error.statusCode === 503 && !error.message.includes("test-secret-key")
  );
});
