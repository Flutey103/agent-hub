const MAX_EDGE = 256
const MAX_BYTES = 256 * 1024
const MAX_INPUT = 8 * 1024 * 1024

/** Crop to a square and compress. SVG is rejected rather than stored or drawn. */
export async function prepareAvatarFile(file: File): Promise<Blob> {
  const name = file.name.toLowerCase()
  if (file.type === "image/svg+xml" || name.endsWith(".svg")) {
    throw new Error("SVG images are not accepted. Use a PNG, JPEG, WebP, or GIF.")
  }
  if (file.size > MAX_INPUT) throw new Error("Choose an image under 8MB.")
  const decoded = await decodeImage(file)
  if (!decoded.width || !decoded.height) {
    decoded.cleanup()
    throw new Error("That file is not a readable image.")
  }
  const side = Math.min(decoded.width, decoded.height)
  const canvas = document.createElement("canvas")
  canvas.width = MAX_EDGE
  canvas.height = MAX_EDGE
  const context = canvas.getContext("2d")
  if (!context) {
    decoded.cleanup()
    throw new Error("Could not prepare the image.")
  }
  context.drawImage(decoded.source, Math.floor((decoded.width - side) / 2), Math.floor((decoded.height - side) / 2), side, side, 0, 0, MAX_EDGE, MAX_EDGE)
  decoded.cleanup()
  const blob = await compress(canvas)
  if (blob.size > MAX_BYTES) throw new Error("Image must be 256KB or smaller.")
  return blob
}

async function decodeImage(file: File): Promise<{ source: CanvasImageSource; width: number; height: number; cleanup: () => void }> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file)
      return { source: bitmap, width: bitmap.width, height: bitmap.height, cleanup: () => bitmap.close() }
    } catch {
      // Some browsers refuse a valid photo here; the element path still works.
    }
  }
  const url = URL.createObjectURL(file)
  const image = new Image()
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error("That file is not a readable image."))
      image.src = url
    })
  } catch (error) {
    URL.revokeObjectURL(url)
    throw error
  }
  return { source: image, width: image.naturalWidth, height: image.naturalHeight, cleanup: () => URL.revokeObjectURL(url) }
}

function compress(canvas: HTMLCanvasElement): Promise<Blob> {
  const attempts: [string, number][] = [
    ["image/webp", 0.86],
    ["image/jpeg", 0.86],
    ["image/jpeg", 0.7],
    ["image/jpeg", 0.5],
  ]
  return new Promise((resolve, reject) => {
    const next = (index: number) => {
      if (index >= attempts.length) {
        reject(new Error("Could not compress that image under 256KB."))
        return
      }
      const [type, quality] = attempts[index]
      canvas.toBlob(
        (blob) => {
          if (blob && blob.size > 0 && blob.size <= MAX_BYTES) resolve(blob)
          else next(index + 1)
        },
        type,
        quality,
      )
    }
    next(0)
  })
}
