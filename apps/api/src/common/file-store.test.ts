import { describe, expect, it } from 'vitest';
import { assertDocumentUpload, objectPath, safeFilename, sniffMime, type UploadLike } from './file-store.js';

const upload = (buffer: Buffer, mimetype: string, name = 'x'): UploadLike =>
  ({ buffer, mimetype, originalname: name, size: buffer.length });

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);
const PDF = Buffer.from('%PDF-1.7\n%âãÏÓ\n', 'binary');
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')]);

describe('upload content verification — the claim is never trusted', () => {
  it('accepts each allowed format when the bytes match the claim', () => {
    expect(() => assertDocumentUpload(upload(PNG, 'image/png'))).not.toThrow();
    expect(() => assertDocumentUpload(upload(JPEG, 'image/jpeg'))).not.toThrow();
    expect(() => assertDocumentUpload(upload(PDF, 'application/pdf'))).not.toThrow();
    expect(() => assertDocumentUpload(upload(WEBP, 'image/webp'))).not.toThrow();
  });

  it('refuses an HTML page posted as a PNG — the stored-XSS route', () => {
    const html = Buffer.from('<script>alert(document.cookie)</script>');
    expect(() => assertDocumentUpload(upload(html, 'image/png'))).toThrow(/not a readable/i);
  });

  it('refuses an SVG, whatever it claims to be (SVG carries script)', () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    expect(() => assertDocumentUpload(upload(svg, 'image/png'))).toThrow();
    expect(() => assertDocumentUpload(upload(svg, 'image/svg+xml'))).toThrow();
  });

  it('refuses a PHP web shell renamed to .jpg', () => {
    const shell = Buffer.from('<?php system($_GET["c"]); ?>');
    expect(() => assertDocumentUpload(upload(shell, 'image/jpeg', 'shell.jpg'))).toThrow();
  });

  it('refuses a real PDF that lies about being an image', () => {
    expect(() => assertDocumentUpload(upload(PDF, 'image/png'))).toThrow(/really a PDF/i);
  });

  it('refuses an executable', () => {
    expect(() => assertDocumentUpload(upload(Buffer.from([0x7f, 0x45, 0x4c, 0x46]), 'application/pdf'))).toThrow();
  });

  it('sniffs formats independently of any claim', () => {
    expect(sniffMime(PNG)).toBe('image/png');
    expect(sniffMime(Buffer.from('not a file'))).toBeNull();
  });
});

describe('stored paths cannot escape the storage root', () => {
  it('refuses traversal in an object key', () => {
    expect(objectPath('../../../../etc/passwd')).toBeNull();
    expect(objectPath('documents/../../../root/.ssh/id_rsa')).toBeNull();
  });

  it('strips path characters out of the display filename', () => {
    expect(safeFilename('../../etc/passwd', 'png')).not.toContain('/');
    expect(safeFilename('a b;rm -rf.png', 'png')).toBe('a_b_rm_-rf.png');
  });
});
