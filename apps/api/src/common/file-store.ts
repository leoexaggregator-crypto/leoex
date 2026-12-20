import { createHash, randomUUID } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import type { Readable } from 'node:stream';

/**
 * Object store behind the `files` table, backed by an S3-compatible bucket
 * (Cloudflare R2 in production).
 *
 * Objects are written under a random key and only ever reach a browser
 * through an authenticated endpoint that streams them. The database row is
 * the source of truth for "does this file exist and who owns it"; the
 * object key is random so a path can never be guessed from a seller id.
 */
export interface UploadLike {
  readonly buffer: Buffer;
  readonly originalname: string;
  readonly mimetype: string;
  readonly size: number;
}

export const DOCUMENT_MIMES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

export const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024;

// ── S3 / R2 client ──────────────────────────────────────────────────────
// S3_ENDPOINT / S3_BUCKET / S3_ACCESS_KEY / S3_SECRET_KEY are read once at
// module load. In production these point at the Cloudflare R2 bucket; in
// local development they can point at any S3-compatible server (e.g. MinIO).
function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

let _client: S3Client | null = null;
function s3(): S3Client {
  if (_client) return _client;
  _client = new S3Client({
    region: 'auto',
    endpoint: env('S3_ENDPOINT'),
    credentials: {
      accessKeyId: env('S3_ACCESS_KEY'),
      secretAccessKey: env('S3_SECRET_KEY'),
    },
    // R2 works with either addressing style; path-style avoids any bucket
    // DNS/subdomain requirements.
    forcePathStyle: true,
  });
  return _client;
}

function bucketName(): string {
  return env('S3_BUCKET');
}

async function streamToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/**
 * What the bytes actually are, ignoring what the client claimed.
 *
 * The multipart Content-Type is attacker-controlled: anyone can post an HTML
 * page, a script or a polyglot labelled `image/png`. Reading the file's own
 * signature is the only way to know, so the claim is checked against the
 * content and a mismatch is refused before anything touches the disk.
 */
export function sniffMime(buffer: Buffer): string | null {
  const startsWith = (...bytes: number[]): boolean =>
    buffer.length >= bytes.length && bytes.every((b, i) => buffer[i] === b);

  if (startsWith(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (buffer.toString('ascii', 0, 5) === '%PDF-') return 'application/pdf';
  return null;
}

export function assertDocumentUpload(file: UploadLike | undefined): asserts file is UploadLike {
  if (!file || !file.buffer?.length) {
    throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'Attach a file' });
  }
  if (!DOCUMENT_MIMES[file.mimetype]) {
    throw new BadRequestException({ code: 'UNSUPPORTED_FILE', message: 'Upload a JPG, PNG, WEBP or PDF' });
  }
  if (file.size > MAX_DOCUMENT_BYTES || file.buffer.length > MAX_DOCUMENT_BYTES) {
    throw new BadRequestException({ code: 'FILE_TOO_LARGE', message: 'Files must be 8 MB or smaller' });
  }
  // The content must be what it says it is. This is what stops a script, an
  // HTML page or an SVG being stored under a .png name and later served back.
  const actual = sniffMime(file.buffer);
  if (!actual) {
    throw new BadRequestException({ code: 'UNSUPPORTED_FILE', message: 'That file is not a readable JPG, PNG, WEBP or PDF' });
  }
  if (actual !== file.mimetype) {
    throw new BadRequestException({
      code: 'FILE_TYPE_MISMATCH',
      message: `This file is really a ${actual.split('/')[1]?.toUpperCase()} but was sent as ${file.mimetype.split('/')[1]?.toUpperCase()}. Upload it with its real format.`,
    });
  }
}

/** Writes the bytes to the bucket and returns what the `files` row needs. */
export async function persistUpload(bucket: string, file: UploadLike): Promise<{
  objectKey: string; filename: string; mime: string; sizeBytes: number; checksum: string;
}> {
  // Extension follows the verified content, never the client's claim.
  const ext = DOCUMENT_MIMES[sniffMime(file.buffer) ?? file.mimetype] ?? 'bin';
  const objectKey = `${bucket}/${new Date().toISOString().slice(0, 10)}/${randomUUID()}.${ext}`;
  await s3().send(new PutObjectCommand({
    Bucket: bucketName(),
    Key: objectKey,
    Body: file.buffer,
    ContentType: file.mimetype,
  }));
  return {
    objectKey,
    filename: safeFilename(file.originalname, ext),
    mime: file.mimetype,
    sizeBytes: file.size,
    checksum: createHash('sha256').update(file.buffer).digest('hex'),
  };
}

/** Whether the object still exists in the bucket. */
export async function objectExists(objectKey: string): Promise<boolean> {
  try {
    await s3().send(new HeadObjectCommand({ Bucket: bucketName(), Key: objectKey }));
    return true;
  } catch {
    return false;
  }
}

/** A readable stream of the object, or null if it is missing. */
export async function objectStream(objectKey: string): Promise<Readable | null> {
  try {
    const out = await s3().send(new GetObjectCommand({ Bucket: bucketName(), Key: objectKey }));
    return (out.Body as Readable) ?? null;
  } catch {
    return null;
  }
}

/**
 * The whole object in memory.
 *
 * For things that are read as a unit rather than streamed to a client — a
 * waybill page that has to be rendered, say. Returns null rather than throwing
 * when the blob is gone, because a missing file is a state the caller has to
 * explain to someone, not a crash.
 */
export async function readObject(objectKey: string): Promise<Buffer | null> {
  const stream = await objectStream(objectKey);
  return stream ? streamToBuffer(stream) : null;
}

/**
 * Removes the stored object.
 *
 * Returns whether there was anything to remove rather than throwing on a
 * missing file: a row whose blob is already gone is exactly the state this is
 * being called to clean up.
 */
export async function deleteObject(objectKey: string): Promise<boolean> {
  const existed = await objectExists(objectKey);
  try {
    await s3().send(new DeleteObjectCommand({ Bucket: bucketName(), Key: objectKey }));
  } catch {
    return false;
  }
  return existed;
}

export function safeFilename(name: string, ext: string): string {
  const base = (name ?? 'file').replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '_').slice(0, 80) || 'file';
  return `${base}.${ext}`;
}

/**
 * Streams a stored upload to the browser with the headers every private file
 * needs: a PDF goes out as a download (an inline PDF can run script on our
 * origin), images stay inline so a reviewer can simply look at them, and the
 * response is sandboxed and never cached.
 *
 * Returns whether a stream was found and piped — callers use this the same
 * way they used the old synchronous call, just with `await` in front of it.
 */
export async function sendStoredFile(
  res: { setHeader(name: string, value: string): unknown },
  file: { objectKey: string; mime: string; sizeBytes: number; filename: string },
): Promise<boolean> {
  const stream = await objectStream(file.objectKey);
  if (!stream) return false;
  res.setHeader('Content-Type', file.mime);
  res.setHeader('Content-Length', String(file.sizeBytes));
  const disposition = file.mime === 'application/pdf' ? 'attachment' : 'inline';
  res.setHeader('Content-Disposition', `${disposition}; filename="${file.filename.replace(/[^\w.-]/g, '_')}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; object-src 'none'; sandbox");
  res.setHeader('Cache-Control', 'private, no-store');
  stream.pipe(res as unknown as NodeJS.WritableStream);
  return true;
}
