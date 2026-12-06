import type { Box, DrawSpec, QuestionScore } from '../../shared/types'
import { pageUrl } from './api'

/** 尺規橫向的格數，和主程式的 UNITS 一樣 */
const UNITS = 20
const MAX = 1568
const RED = '#d0021b'

const images = new Map<string, Promise<HTMLImageElement>>()
function load(url: string): Promise<HTMLImageElement> {
  let p = images.get(url)
  if (!p) {
    p = new Promise((done, fail) => {
      const img = new Image()
      img.crossOrigin = 'anonymous'
      img.onload = () => done(img)
      img.onerror = () => fail(new Error('讀不到頁面圖片'))
      img.src = url
    })
    images.set(url, p)
    if (images.size > 24) images.delete(images.keys().next().value!)
  }
  return p
}

const fmt = (n: number) => String(Math.round(n * 10) / 10)

/** 給 AI 看的圖：四邊有尺規，可以放大局部，可以畫上紅筆分數 */
export async function drawSpec(spec: DrawSpec): Promise<Uint8Array> {
  const img = await load(pageUrl(spec.examId, spec.source, spec.page))
  const W = img.naturalWidth
  const H = img.naturalHeight
  const [al, at, ar, ab] = spec.area ?? [0, 0, 1, 1]
  const sx = Math.max(0, al) * W
  const sy = Math.max(0, at) * H
  const sw = (Math.min(1, ar) - Math.max(0, al)) * W
  const sh = (Math.min(1, ab) - Math.max(0, at)) * H
  const M = 40
  const scale = Math.min((MAX - 2 * M) / sw, (MAX - 2 * M) / sh, spec.area ? 4 : 1)
  const cw = Math.round(sw * scale)
  const ch = Math.round(sh * scale)
  const canvas = document.createElement('canvas')
  canvas.width = cw + 2 * M
  canvas.height = ch + 2 * M
  const g = canvas.getContext('2d')!
  g.fillStyle = '#fff'
  g.fillRect(0, 0, canvas.width, canvas.height)
  g.drawImage(img, sx, sy, sw, sh, M, M, cw, ch)

  // 尺規：一格是頁寬的 1/20
  const unit = W / UNITS
  const px = unit * scale
  const step = px >= 160 ? 0.5 : px >= 30 ? 1 : 2
  g.font = `600 ${Math.round(M * 0.42)}px -apple-system, sans-serif`
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  const toX = (u: number) => M + (u * unit - sx) * scale
  const toY = (u: number) => M + (u * unit - sy) * scale
  for (let u = Math.ceil(sx / unit / step) * step; u * unit <= sx + sw + 0.5; u += step) {
    const x = toX(u)
    g.strokeStyle = u % 5 === 0 ? 'rgba(20,110,255,.28)' : 'rgba(20,110,255,.13)'
    g.lineWidth = 1
    g.beginPath()
    g.moveTo(x, M)
    g.lineTo(x, M + ch)
    g.stroke()
    g.fillStyle = '#1557c0'
    g.fillText(fmt(u), x, M / 2)
    g.fillText(fmt(u), x, M + ch + M / 2)
  }
  for (let u = Math.ceil(sy / unit / step) * step; u * unit <= sy + sh + 0.5; u += step) {
    const y = toY(u)
    g.strokeStyle = u % 5 === 0 ? 'rgba(20,110,255,.28)' : 'rgba(20,110,255,.13)'
    g.beginPath()
    g.moveTo(M, y)
    g.lineTo(M + cw, y)
    g.stroke()
    g.fillStyle = '#1557c0'
    g.fillText(fmt(u), M / 2, y)
    g.fillText(fmt(u), M + cw + M / 2, y)
  }

  if (spec.scores?.length) redPen(g, spec.scores, spec.total, (b) => [toX((b[0] * W) / unit), toY((b[1] * H) / unit), toX((b[2] * W) / unit), toY((b[3] * H) / unit)], M, cw, scale)

  const blob = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), 'image/jpeg', 0.85))
  return new Uint8Array(await blob.arrayBuffer())
}

function redPen(g: CanvasRenderingContext2D, scores: QuestionScore[], total: string | undefined, place: (b: Box) => number[], M: number, cw: number, scale: number) {
  const size = Math.max(20, Math.round(46 * Math.min(1, scale * 1.4)))
  g.textAlign = 'right'
  g.textBaseline = 'top'
  const loose: QuestionScore[] = []
  for (const s of scores) {
    if (!s.region) {
      loose.push(s)
      continue
    }
    const [l, t, r, b] = place(s.region)
    g.strokeStyle = s.by === 'teacher' ? 'rgba(234,120,0,.85)' : 'rgba(208,2,27,.6)'
    g.setLineDash([8, 6])
    g.lineWidth = 2
    g.strokeRect(l, t, r - l, b - t)
    g.setLineDash([])
    g.font = `700 ${size}px -apple-system, sans-serif`
    g.fillStyle = s.by === 'teacher' ? '#d46b00' : RED
    const mark = s.score === s.maxScore ? '✓ ' : s.score === 0 ? '✗ ' : ''
    const label = `${mark}${s.score}/${s.maxScore}`
    const w = g.measureText(label).width
    // 分數寫在框外，才不會蓋到學生的算式：右邊放得下就放右邊，否則放左邊，都不行才放框內
    const right = M + cw
    const [x, align] = r + 10 + w <= right ? [r + 10, 'left'] : l - 10 - w >= M ? [l - 10, 'right'] : [Math.min(r, right) - 6, 'right']
    g.textAlign = align as CanvasTextAlign
    g.fillStyle = 'rgba(255,255,255,.85)'
    g.fillRect(align === 'left' ? x - 3 : x - w - 3, t + 2, w + 6, size * 1.1)
    g.fillStyle = s.by === 'teacher' ? '#d46b00' : RED
    g.fillText(label, x, t + 4)
    g.textAlign = 'right'
  }
  g.font = `700 ${size}px -apple-system, sans-serif`
  let y = M + 8
  if (total) {
    g.fillStyle = RED
    g.fillText(`總分 ${total}`, M + cw - 8, y)
    y += size * 1.2
  }
  g.font = `600 ${Math.round(size * 0.7)}px -apple-system, sans-serif`
  for (const s of loose) {
    g.fillStyle = s.by === 'teacher' ? '#d46b00' : RED
    g.fillText(`第 ${s.questionId} 題 ${s.score}/${s.maxScore}`, M + cw - 8, y)
    y += size * 0.9
  }
}
