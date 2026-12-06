import { useState, type CSSProperties } from 'react'
import type { Exam, Paper } from '../../shared/types'
import { pageUrl, paperLabel } from './api'

type Filter = [string, (p: Paper) => boolean]
const FILTERS: Filter[] = [
  ['全部', () => true],
  ['還沒改', (p) => p.status === 'pending'],
  ['AI 改好待確認', (p) => p.status === 'graded' && !p.confirmed],
  ['AI 有疑問', (p) => !!p.doubt && !p.confirmed],
  ['AI 沒把握', (p) => p.confidence === 'low' && !p.confirmed],
  ['待重查、重改', (p) => !!p.recheck || !!p.regradeNote],
  ['重查後有改', (p) => !p.confirmed && p.scores.some((s) => s.by === 'ai' && !!s.prev)],
  ['老師改過', (p) => p.scores.some((s) => s.by === 'teacher')],
  ['重複掃描', (p) => !!p.dupOf],
  ['已確認', (p) => p.confirmed]
]

function state(p: Paper): [string, string] {
  if (p.confirmed) return ['已確認', 'done']
  if (p.doubt) return ['有疑問', 'caution']
  if (p.recheck || p.regradeNote) return ['待重查', 'caution']
  if (p.status === 'graded') return [p.confidence === 'low' ? '沒把握' : '待確認', p.confidence === 'low' ? 'caution' : '']
  return ['還沒改', '']
}

export default function Browser({ exam, busy, current, onOpen }: { exam: Exam; busy: string[]; current: string | null; onOpen(id: string): void }) {
  const [filter, setFilter] = useState(0)
  const [q, setQ] = useState('')
  const max = exam.answerKey.reduce((a, x) => a + x.maxScore, 0)
  const words = q.trim()
  const shown = exam.papers.filter(FILTERS[filter]![1]).filter((p) => !words || `${p.seat} ${p.name} ${p.id} 第${p.page}頁`.includes(words))
  const graded = exam.papers.filter((p) => p.status === 'graded')
  const avg = graded.length ? graded.reduce((a, p) => a + (p.total ?? 0), 0) / graded.length : 0
  return (
    <main className="browser">
      <nav>
        <input id="search" placeholder="找座號、姓名或頁碼" value={q} onChange={(e) => setQ(e.target.value)} />
        {FILTERS.map(([name, f], i) => {
          const n = exam.papers.filter(f).length
          return (
            <button key={name} aria-pressed={i === filter} onClick={() => setFilter(i)}>
              {name}
              <span>{n}</span>
            </button>
          )
        })}
        <h2>{exam.name}</h2>
        <p className="stat">
          已改 {graded.length} / {exam.papers.length} 份
          <br />
          平均 {avg.toFixed(1)} / {max}
        </p>
      </nav>
      <div className="shelves">
        <h2>
          {FILTERS[filter]![0]}
          <span>{shown.length} 份</span>
        </h2>
        <div className="cards">
          {shown.map((p) => {
            const [label, cls] = state(p)
            return (
              <button key={p.id} className={p.id === current ? 'at' : ''} onClick={() => onOpen(p.id)}>
                <img src={pageUrl(exam.id, 'student', p.page)} loading="lazy" />
                <i className="bar" style={{ '--part': p.scores.length / Math.max(1, exam.answerKey.length) } as CSSProperties} />
                <div className="caption">
                  <span>{paperLabel(p)}</span>
                  <b>{p.scores.length ? `${p.total}` : ''}</b>
                </div>
                <div className="caption">
                  <em className="dim">{p.id}</em>
                  <em className={cls}>{busy.includes(p.id) ? 'AI 正在改' : label}</em>
                </div>
              </button>
            )
          })}
        </div>
      </div>
    </main>
  )
}
