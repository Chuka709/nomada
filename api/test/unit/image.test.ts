import { describe, expect, it } from 'vitest';
import { sniffImage } from '../../src/common/image';

describe('sniffImage', () => {
  it('эхний байтаар: JPEG, PNG, WebP; бусад (SVG, HTML, GIF, хоосон, тасархай) → null', () => {
    expect(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffImage(Buffer.from('89504e470d0a1a0a00', 'hex'))).toBe('image/png');
    expect(sniffImage(Buffer.from('RIFF\x10\0\0\0WEBPVP8 ', 'latin1'))).toBe('image/webp');
    for (const s of ['', '<svg/>', '<!doctype html>', 'GIF89a', 'RIFF\0\0\0\0WAVE', '\x89PNG']) {
      expect(sniffImage(Buffer.from(s, 'latin1')), s).toBeNull();
    }
  });
});
