const SIZE = 256;

/**
 * Turn any image the browser can open into a small square one: centre-cropped,
 * and redrawn as a bitmap, which also drops metadata such as a photo's location.
 */
export async function squarePicture(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    try { await image.decode(); } catch { throw new Error('That file could not be opened as a picture.'); }
    // An SVG without a size of its own reports 0; draw it to fill the square.
    const width = image.naturalWidth || SIZE;
    const height = image.naturalHeight || SIZE;
    const scale = SIZE / Math.min(width, height);
    const canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser could not prepare the picture.');
    context.imageSmoothingQuality = 'high';
    // Place the whole image and let the canvas crop it: cutting a source rectangle goes wrong for an SVG without a size.
    context.drawImage(image, (SIZE - width * scale) / 2, (SIZE - height * scale) / 2, width * scale, height * scale);
    // Browsers that cannot write WebP fall back to PNG by themselves.
    return canvas.toDataURL('image/webp', 0.9);
  } finally {
    URL.revokeObjectURL(url);
  }
}
