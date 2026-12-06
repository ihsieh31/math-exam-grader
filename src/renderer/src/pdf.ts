import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

const TARGET_WIDTH = 2000

export async function renderPdf(
  data: Uint8Array,
  onPage: (page: number, jpeg: Uint8Array, total: number) => Promise<void>
): Promise<number> {
  const task = pdfjs.getDocument({ data })
  const doc = await task.promise
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')!
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i)
    const base = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({ scale: TARGET_WIDTH / base.width })
    canvas.width = Math.round(viewport.width)
    canvas.height = Math.round(viewport.height)
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    await page.render({ canvas, canvasContext: ctx, viewport, intent: 'print' }).promise
    const blob = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), 'image/jpeg', 0.9))
    await onPage(i, new Uint8Array(await blob.arrayBuffer()), doc.numPages)
    page.cleanup()
  }
  const n = doc.numPages
  await task.destroy()
  return n
}
