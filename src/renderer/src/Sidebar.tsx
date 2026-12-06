import { useEffect, useState } from 'react'
import type { Exam, JobView, LearningView, Paper } from '../../shared/types'
import { api } from './api'
import { say } from './ui'

const SURE: Record<string, string> = { high: '有把握', medium: '大致確定', low: '沒把握' }

function ScoreInput({ value, max, onFocus, onSave }: { value: number | null; max: number; onFocus(): void; onSave(n: number): void }) {
  const [text, setText] = useState(value === null ? '' : String(value))
  useEffect(() => setText(value === null ? '' : String(value)), [value])
  const save = () => {
    if (text.trim() === '' || Number(text) === value) return
    const n = Number(text)
    if (!Number.isFinite(n) || n < 0 || n > max) {
      say(`分數要在 0 到 ${max} 之間`, { caution: true })
      setText(value === null ? '' : String(value))
      return
    }
    onSave(n)
  }
  return (
    <input
      className="score-in"
      inputMode="decimal"
      value={text}
      onFocus={onFocus}
      onChange={(e) => setText(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        if (e.key === 'Escape') {
          setText(value === null ? '' : String(value))
          ;(e.target as HTMLInputElement).blur()
        }
      }}
    />
  )
}

function Field({ label, value, onFocus, onSave }: { label: string; value: string; onFocus(): void; onSave(v: string): void }) {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  return (
    <label className="field">
      {label}
      <input value={text} onFocus={onFocus} onChange={(e) => setText(e.target.value)} onBlur={() => text !== value && onSave(text.trim())} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
    </label>
  )
}

export default function Sidebar({ exam, paper, job, learning, picked, onPick }: { exam: Exam; paper: Paper | null; job: JobView | undefined; learning: LearningView; picked: string | null; onPick(q: string | null): void }) {
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  useEffect(() => {
    setReason('')
    setNote('')
  }, [paper?.id])
  if (!paper) return <aside className="side"><p className="empty">點一格看那一份考卷。</p></aside>
  const max = exam.answerKey.reduce((a, q) => a + q.maxScore, 0)
  const hold = () => job && !job.paused && api.pausePane(job.pane)
  // 老師改過、還沒說原因的題目
  const fixed = paper.scores.filter((s) => s.by === 'teacher' && s.fix && !s.fix.reason).map((s) => s.questionId)
  const label = (id: string) => exam.answerKey.find((q) => q.id === id)?.label ?? id
  const busy = !!job

  return (
    <aside className="side">
      <div className="items">
        <header className="side-head">
          <h3>
            {paper.id}
            <span>第 {paper.page} 頁</span>
          </h3>
          {paper.confirmed ? <em className="done">已確認</em> : paper.status === 'graded' ? <em className="dim">待確認</em> : <em className="dim">還沒改</em>}
        </header>
        <div className="who-row">
          <Field label="座號" value={paper.seat} onFocus={hold} onSave={(v) => api.teacherInfo(paper.id, { seat: v })} />
          <Field label="姓名" value={paper.name} onFocus={hold} onSave={(v) => api.teacherInfo(paper.id, { name: v })} />
        </div>
        {!exam.answerKey.length && <p className="hint">還沒有答案配分。到「答案配分」建立，或讓 AI 讀解答卷整理。</p>}
        {exam.answerKey.map((q) => {
          const s = paper.scores.find((x) => x.questionId === q.id)
          const stat = learning.questions.find((x) => x.id === q.id)
          const shown = s?.by === 'teacher' ? s.was?.deductions : s?.deductions
          return (
            <div key={q.id} className={`q${picked === q.id ? ' selected' : ''}${s?.by === 'teacher' ? ' mine' : ''}`} onClick={() => onPick(q.id)}>
              <div className="kind">
                <b>{q.label}</b>
                {s?.by === 'teacher' && <em>{s.was ? `你改過（AI 原本 ${s.was.score} 分）` : '你給的'}</em>}
                {s?.by === 'ai' && s.prev && <em className="recheck">重查後 {s.prev.score} → {s.score}</em>}
                {stat?.unstable && <em className="caution" title="你有時改高、有時改低，AI 這一題看不準">容易看錯</em>}
                <span className="spacer" />
                <ScoreInput value={s?.score ?? null} max={q.maxScore} onFocus={hold} onSave={(n) => api.teacherScore(paper.id, q.id, n)} />
                <span className="max">/ {q.maxScore}</span>
              </div>
              {shown && shown.length > 0 ? (
                <ul className={`cuts${s?.by === 'teacher' ? ' was' : ''}`}>
                  {shown.map((d, i) => (
                    <li key={i}>
                      <b>{d.type}</b>
                      <span>−{d.points}</span>
                      {d.note}
                      {d.rule && <i title="用了這條規則">{d.rule}</i>}
                    </li>
                  ))}
                </ul>
              ) : (
                s?.by === 'ai' && s.comment && <p>{s.comment}</p>
              )}
              {s?.fix?.type && (
                <p className="fix">
                  你的扣法：「{s.fix.type}」{s.fix.points === 0 ? '不扣分' : `扣 ${s.fix.points} 分`}
                  {s.fix.reason && `。${s.fix.reason}`}
                </p>
              )}
              {s?.fix && !s.fix.type && s.fix.reason && <p className="fix">{s.fix.reason}</p>}
              {s?.fix && !s.fix.type && (s.was?.deductions.length ?? 0) > 1 && (
                <p className="ask">
                  你改的是哪一項？
                  {s.was!.deductions.map((d) => (
                    <button key={d.type} onClick={() => api.attribute(paper.id, q.id, d.type).then((ok) => !ok && say('這一項扣的分數不夠你改的幅度', { caution: true }))}>
                      {d.type}
                    </button>
                  ))}
                </p>
              )}
            </div>
          )
        })}
        {exam.answerKey.length > 0 && (
          <div className="sum">
            <span>總分</span>
            <b>
              {paper.total ?? '—'}
              <small> / {max}</small>
            </b>
          </div>
        )}
        {(paper.summary || paper.confidence || paper.doubt) && (
          <div className="notes">
            {paper.confidence && <p>AI 的把握：<span className={paper.confidence === 'low' ? 'caution' : ''}>{SURE[paper.confidence]}</span></p>}
            {paper.summary && <p>AI 評語：{paper.summary}</p>}
            {paper.doubt && <p className="caution">AI 有疑問：{paper.doubt}</p>}
          </div>
        )}
      </div>
      <footer className="side-foot">
        {fixed.length > 0 && !job && (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (!reason.trim()) return
              api.explain(paper.id, fixed, reason.trim()).then(() => say(`已記住。只會用在${fixed.map(label).join('、')}同樣的錯誤，先試行`))
              setReason('')
            }}
          >
            <input placeholder={`為什麼這樣改${fixed.map(label).join('、')}？（只用在同一題同樣的錯誤）`} value={reason} onChange={(e) => setReason(e.target.value)} />
            <button className="primary" disabled={!reason.trim()}>
              記下
            </button>
          </form>
        )}
        {!busy && paper.status === 'graded' && !paper.regradeNote && (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              api.regrade(paper.id, note.trim()).then(() => say('下一個有空的 AI 會先重改這一份'))
              setNote('')
            }}
          >
            <input placeholder="要 AI 重改這一份時，寫上原因" value={note} onChange={(e) => setNote(e.target.value)} />
            <button>重改</button>
          </form>
        )}
        {paper.regradeNote && <p className="hint">等 AI 重改：{paper.regradeNote}</p>}
        {paper.confirmed && (
          <button className="link" onClick={() => api.confirm(paper.id, false)}>
            取消確認
          </button>
        )}
      </footer>
    </aside>
  )
}
