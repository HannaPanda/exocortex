import sharp from 'sharp';

/** Sharp enough on paper, and a diagram of ordinary size stays well under a megabyte. */
const SCALE = 3;
/** No side is drawn larger, whatever size the drawing says it has. */
const MAX_SIDE = 6_000;

/**
 * An SVG of our own making as a PNG, for a place that cannot draw SVG with the
 * fonts it needs. The reader is handed bytes and no address, so nothing in the
 * drawing is loaded from anywhere.
 */
export async function svgToPng(svg: string, width: number, height: number): Promise<Buffer> {
  const scale = Math.min(SCALE, MAX_SIDE / Math.max(width, height, 1));
  return sharp(Buffer.from(svg, 'utf8'), { density: 72 * scale })
    .png({ compressionLevel: 9 })
    .toBuffer();
}
