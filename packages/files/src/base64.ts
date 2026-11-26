import { FileError } from './errors.js';

/** The length of the standard base64 text (with padding) of `bytes` bytes. */
export function base64Length(bytes: number): number {
  return Math.ceil(bytes / 3) * 4;
}

const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/**
 * Strict standard base64 (RFC 4648, with padding, no whitespace, no URL-safe
 * alphabet). `Buffer.from(..., 'base64')` would silently skip invalid
 * characters; a document must not be altered quietly. The size is checked on
 * the text before anything is allocated.
 */
export function decodeBase64(text: string, maxBytes: number): Uint8Array {
  if (text.length > base64Length(maxBytes)) {
    throw new FileError('file_too_large', `The file is larger than the limit of ${maxBytes} bytes.`);
  }
  if (!BASE64.test(text)) throw new FileError('invalid_encoding', 'The content is not valid base64 (standard alphabet, with padding, without line breaks).');
  return new Uint8Array(Buffer.from(text, 'base64'));
}

export function encodeBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}
