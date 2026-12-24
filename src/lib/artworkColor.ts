// Pick an accent colour from album art.
//
// The image is decoded by the browser and downscaled onto a tiny canvas, then the
// pixels are averaged with a bias toward saturated colours (so a mostly-grey cover
// with a red logo yields red, not grey). The previous backend version averaged the
// *compressed* JPEG/PNG bytes, which is effectively noise.

const SAMPLE_SIZE = 32;
const cache = new Map<string, string>();

function toHex(r: number, g: number, b: number): string {
  const h = (v: number) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Artwork failed to decode"));
    img.src = src;
  });
}

/** Returns a "#rrggbb" accent for the artwork, or null if it can't be decoded. */
export async function accentFromArtwork(src: string): Promise<string | null> {
  const cached = cache.get(src);
  if (cached) return cached;

  let img: HTMLImageElement;
  try {
    img = await loadImage(src);
  } catch {
    return null;
  }

  const canvas = document.createElement("canvas");
  canvas.width = SAMPLE_SIZE;
  canvas.height = SAMPLE_SIZE;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
  const { data } = ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);

  let rSum = 0, gSum = 0, bSum = 0, wSum = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
    if (a < 128) continue;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    // Skip near-black and near-white; they make poor accents.
    if (max < 40 || min > 225) continue;
    const saturation = max === 0 ? 0 : (max - min) / max;
    const weight = 0.1 + saturation * saturation * 4;
    rSum += r * weight;
    gSum += g * weight;
    bSum += b * weight;
    wSum += weight;
  }
  if (wSum === 0) return null;

  let r = rSum / wSum, g = gSum / wSum, b = bSum / wSum;

  // Keep it readable on the dark pill: lift colours that come out too dark.
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (luminance < 90) {
    const lift = 90 / Math.max(1, luminance);
    r *= lift; g *= lift; b *= lift;
  }

  const hex = toHex(r, g, b);
  cache.set(src, hex);
  if (cache.size > 30) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return hex;
}
