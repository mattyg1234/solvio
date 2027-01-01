/**
 * Joel, 1 Jan 2027: staff take the ticket photo straight from the phone camera at the Door.
 * A phone camera photo is often 3–8 MB, over the 4 MB upload limit, so it is scaled down
 * in the browser first (longest side 1800px, JPEG) — plenty to read a voucher, and small
 * enough for the invoice email. Anything the browser can't decode is sent as it is.
 */
export async function shrinkPhoto(file: File, maxSide = 1800, quality = 0.82): Promise<File> {
  if (typeof document === "undefined" || !file.type.startsWith("image/")) return file;
  // Small enough already, and a type the Hub stores as it is.
  if (file.size <= 900 * 1024 && /^image\/(jpeg|png|webp)$/.test(file.type)) return file;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" } as ImageBitmapOptions);
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext("2d");
    if (!g) return file;
    g.drawImage(bitmap, 0, 0, w, h);
    bitmap.close?.();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (!blob || blob.size >= file.size) return file;
    const name = `${file.name.replace(/\.[^.]+$/, "") || "ticket"}.jpg`;
    return new File([blob], name, { type: "image/jpeg", lastModified: Date.now() });
  } catch {
    return file;
  }
}
