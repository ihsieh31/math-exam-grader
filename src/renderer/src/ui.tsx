import { useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'

const ICON = {
  prev: 'M10 3.5 5.5 8l4.5 4.5',
  next: 'M6 3.5 10.5 8 6 12.5',
  fit: 'M4 2.5h8v11H4zM6.5 5.5h3M6.5 8h3'
}
export function IconButton({ icon, title, onClick, disabled }: { icon: keyof typeof ICON; title: string; onClick(): void; disabled?: boolean }) {
  return (
    <button className="icon" aria-label={title.split('　')[0]} title={title} disabled={disabled} onClick={onClick}>
      <svg viewBox="0 0 16 16" aria-hidden>
        <path d={ICON[icon]} />
      </svg>
    </button>
  )
}

export const isStill = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/** 切換畫面，前後位置會連起來 */
export function morph(change: () => void) {
  if (isStill() || !document.hasFocus() || !document.startViewTransition) return change()
  const t = document.startViewTransition(() => flushSync(change))
  for (const p of [t.finished, t.ready]) p.catch(() => {})
}

interface Message {
  id: number
  text: string
  caution?: boolean
  action?: { label: string; run(): void }
}
let message: Message | null = null
let timer = 0
const listeners = new Set<() => void>()
const put = (next: Message | null) => {
  message = next
  listeners.forEach((cb) => cb())
}

/** 在工具列中間顯示一句話 */
export function say(text: string, more: { caution?: boolean; action?: Message['action'] } = {}) {
  clearTimeout(timer)
  put({ id: Date.now(), text, ...more })
  timer = window.setTimeout(put, more.action ? 8000 : 4000, null)
}

export function Messages() {
  const m = useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => message
  )
  return (
    <div className="messages" role="status">
      {m && (
        <p key={m.id} className={m.caution ? 'caution' : ''}>
          {m.text}
          {m.action && (
            <button
              onClick={() => {
                put(null)
                m.action!.run()
              }}
            >
              {m.action.label}
            </button>
          )}
        </p>
      )}
    </div>
  )
}

const KEYS: [string, [string, string][]][] = [
  ['批改', [['Return', '確認，下一份'], ['← →', '上一份、下一份'], ['Z', '整頁或符合寬度'], ['Esc', '取消選取']]],
  ['看考卷', [['⌘ 1', '瀏覽'], ['⌘ 2　⌘ 3　⌘ 4', '1 格、4 格、8 格'], ['⌘ K', '答案配分'], ['⌘ L', '規則'], ['雙擊格子標題', '放大或回到全部格子']]],
  ['AI', [['⌘ J', '檢查 AI 的成果'], ['⌘ .', '暫停或繼續全部 AI']]]
]

export function Keys() {
  return (
    <div popover="auto" id="keys" className="keys" aria-label="快速鍵">
      {KEYS.map(([title, list]) => (
        <section key={title}>
          <h2>{title}</h2>
          <dl>
            {list.map(([key, what]) => (
              <div key={key}>
                <dt>{what}</dt>
                <dd>{key}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  )
}
