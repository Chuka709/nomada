const MAX_SIDE = 1600;

/** Файл сонгох цонх. Хаавал `null`. */
function pick(accept: string, camera: boolean): Promise<File | null> {
  return new Promise((done) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    if (camera) input.setAttribute('capture', 'environment');
    // iOS хуудсанд залгаагүй input-ийн `change`-ийг заримдаа өгдөггүй.
    input.hidden = true;
    document.body.append(input);
    input.onchange = () => {
      input.remove();
      done(input.files?.[0] ?? null);
    };
    input.addEventListener('cancel', () => {
      input.remove();
      done(null);
    });
    input.click();
  });
}

export const pickFile = (accept: string): Promise<File | null> => pick(accept, false);

/** Багасгаж JPEG болгоно: сүлжээ муутай газар хурдан илгээгдэнэ, EXIF-ийн байршил арилна. */
export async function takePhoto(from: 'camera' | 'any' = 'camera'): Promise<Blob | null> {
  const file = await pick('image/*', from === 'camera');
  if (!file) return null;
  const image = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const k = Math.min(1, MAX_SIDE / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(image.width * k);
    canvas.height = Math.round(image.height * k);
    const g = canvas.getContext('2d');
    if (!g) throw new Error('canvas');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise((done, fail) => {
      canvas.toBlob(
        (b) => {
          if (b) done(b);
          else fail(new Error('toBlob'));
        },
        'image/jpeg',
        0.8,
      );
    });
  } finally {
    image.close();
  }
}
