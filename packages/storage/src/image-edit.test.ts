import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { cropRectangle, editImage, ImageEditError } from './index';

/**
 * A 4×2 picture whose left half is red and right half blue, with the top-left
 * pixel green, so every turn and mirror lands that marker somewhere else.
 */
async function marked(): Promise<Buffer> {
  const width = 4;
  const height = 2;
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 3;
      const colour = x === 0 && y === 0 ? [0, 255, 0] : x < 2 ? [255, 0, 0] : [0, 0, 255];
      pixels.set(colour, offset);
    }
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();
}

async function pixels(
  body: Buffer,
): Promise<{ width: number; height: number; at: (x: number, y: number) => number[] }> {
  const { data, info } = await sharp(body)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    width: info.width,
    height: info.height,
    at: (x, y) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)],
  };
}

const GREEN = [0, 255, 0];
const BLUE = [0, 0, 255];
const NONE = { rotate: 0, flipHorizontal: false, flipVertical: false, crop: null } as const;

describe('editImage', () => {
  it('turns clockwise', async () => {
    const result = await editImage(await marked(), 'image/png', { ...NONE, rotate: 90 });
    const image = await pixels(result.body);
    expect([image.width, image.height]).toEqual([2, 4]);
    expect([result.width, result.height]).toEqual([2, 4]);
    // The top-left marker moves to the top-right corner.
    expect(image.at(1, 0)).toEqual(GREEN);
  });

  it('mirrors after turning, in that order', async () => {
    const result = await editImage(await marked(), 'image/png', {
      ...NONE,
      rotate: 90,
      flipHorizontal: true,
    });
    const image = await pixels(result.body);
    expect(image.at(0, 0)).toEqual(GREEN);
  });

  it('flips top and bottom', async () => {
    const result = await editImage(await marked(), 'image/png', { ...NONE, flipVertical: true });
    const image = await pixels(result.body);
    expect(image.at(0, 1)).toEqual(GREEN);
  });

  it('cuts the crop out of the turned picture', async () => {
    const result = await editImage(await marked(), 'image/png', {
      ...NONE,
      crop: { x: 0.5, y: 0, width: 0.5, height: 1 },
    });
    const image = await pixels(result.body);
    expect([image.width, image.height]).toEqual([2, 2]);
    expect(image.at(0, 0)).toEqual(BLUE);
  });

  it('keeps the format it was given', async () => {
    const jpeg = await sharp(await marked())
      .jpeg()
      .toBuffer();
    const result = await editImage(jpeg, 'image/jpeg', { ...NONE, rotate: 180 });
    expect(result.mimeType).toBe('image/jpeg');
    expect((await sharp(result.body).metadata()).format).toBe('jpeg');
  });

  it('refuses a GIF and bytes that are no picture', async () => {
    await expect(editImage(await marked(), 'image/gif', NONE)).rejects.toBeInstanceOf(
      ImageEditError,
    );
    await expect(editImage(Buffer.from('nope'), 'image/png', NONE)).rejects.toMatchObject({
      reason: 'undecodable',
    });
  });
});

describe('cropRectangle', () => {
  it('never comes back empty or past the edge', () => {
    expect(cropRectangle({ x: 1, y: 1, width: 0.000_1, height: 0.000_1 }, 10, 10)).toEqual({
      left: 9,
      top: 9,
      width: 1,
      height: 1,
    });
    expect(cropRectangle({ x: 0.25, y: 0, width: 0.75, height: 1 }, 1_000, 3)).toEqual({
      left: 250,
      top: 0,
      width: 750,
      height: 3,
    });
  });
});
