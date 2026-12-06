import { useState, type CSSProperties } from 'react'
import type { Exam, JobView, Paper } from '../../shared/types'
import { api, pageUrl, paperLabel } from './api'

export const jobText = (job: JobView, held: boolean) => (job.paused || held ? 'AI 已暫停' : job.quiet ? 'AI 好幾分鐘沒有動靜' : `AI ${job.stage}`)

/** 暫停後可以補一句原因，讓 AI 之後都照做 */
function ResumeForm({ pane }: { pane: number }) {
  const [reason, setReason] = useState('')
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        api.resumePane(pane, reason.trim())
      }}
    >
      <input aria-label="告訴 AI 哪裡不對" placeholder="直接在右邊改分數。寫上原因，就會用在同一題同樣的錯誤" value={reason} onChange={(e) => setReason(e.target.value)} />
      <button className="primary">讓 AI 繼續</button>
    </form>
  )
}

export interface PaneProps {
  index: number
  exam: Exam
  paper: Paper | null
  job: JobView | undefined
  held: boolean
  active: boolean
  solo: boolean
  taken: boolean
  fit: 'page' | 'width'
  picked: string | null
  onFocus(): void
  onPick(questionId: string | null): void
  onConfirm(): void
  onToggleSolo(): void
}

export default function Pane({ index, exam, paper, job, held, active, solo, taken, fit, picked, onFocus, onPick, onConfirm, onToggleSolo }: PaneProps) {
  const max = exam.answerKey.reduce((a, q) => a + q.maxScore, 0)
  const watching = !solo && !!job && !job.paused && !held
  const scored = paper ? paper.scores.length / Math.max(1, exam.answerKey.length) : 0
  const ready = !!paper && paper.status === 'graded' && !paper.confirmed && (!job || job.paused || !!job.upcoming)
  const name = index === 0 ? '自己看' : `第 ${index} 格`
  return (
    <section
      data-pane={index}
      className={`pane${active ? ' active' : ''}${job ? ' ai' : ''}${job?.paused || (job && held) ? ' paused' : ''}`}
      style={{ viewTransitionName: active ? 'current' : `pane-${index}` }}
      onPointerDownCapture={() => !active && onFocus()}
    >
      <header onDoubleClick={onToggleSolo} title={solo ? '雙擊回到全部格子' : '雙擊放大'}>
        <b className="pane-no">{name}</b>
        {paper ? <h2>{paperLabel(paper)}</h2> : <h2 className="dim">沒有考卷</h2>}
        {paper?.confirmed && <em className="done">已確認</em>}
        {job && (
          <em className={job.quiet ? 'caution' : 'job'} role="status">
            <i className={`pulse${job.paused || held || job.quiet ? ' still' : ''}`} />
            {jobText(job, held)}
          </em>
        )}
        {!job && paper?.doubt && (
          <em className="caution clip" title={paper.doubt}>
            AI 有疑問：{paper.doubt}
          </em>
        )}
        {!job && paper?.recheck && <em className="caution">待重查</em>}
        {paper?.dupOf && (
          <em className="dup" title="兩份的掃描圖一模一樣，可能是重複掃描">
            和 {paper.dupOf} 同一張圖
          </em>
        )}
        {!job && !paper?.confirmed && paper?.scores.some((s) => s.by === 'ai' && s.prev) && <em className="recheck">重查後有改</em>}
        <span className="spacer" />
        {paper && paper.total !== null && paper.scores.length > 0 && (
          <span className="total">
            {paper.total}
            <small>/{max}</small>
          </span>
        )}
        {job && !job.paused && !held && <button onClick={() => api.pausePane(index)}>暫停</button>}
        {watching && job!.upcoming && ready && <button onClick={onConfirm}>確認，下一份</button>}
        {!job && !taken && index > 0 && !solo && (
          <button className="invite" title={`讓一個 AI 專門改${name}`} onClick={() => api.copyGuide(index).then(() => window.dispatchEvent(new CustomEvent('invited', { detail: index })))}>
            交給 AI
          </button>
        )}
        <i className="bar" style={{ '--part': scored } as CSSProperties} />
      </header>
      <div className={`viewport fit-${fit}`}>
        {paper ? (
          <div className="sheet">
            <img src={pageUrl(exam.id, 'student', paper.page)} draggable={false} />
            {paper.scores.map((s, n) =>
              s.region ? (
                <div
                  key={s.questionId}
                  className={`pen${s.by === 'teacher' ? ' teacher' : ''}${picked === s.questionId && active ? ' picked' : ''}${s.region[2] > 0.82 ? ' flip' : ''}`}
                  style={{ left: `${s.region[0] * 100}%`, top: `${s.region[1] * 100}%`, width: `${(s.region[2] - s.region[0]) * 100}%`, height: `${(s.region[3] - s.region[1]) * 100}%`, '--n': n } as CSSProperties}
                  onClick={() => {
                    onFocus()
                    onPick(s.questionId)
                  }}
                >
                  <b>
                    {s.score === s.maxScore ? '✓ ' : s.score === 0 ? '✗ ' : ''}
                    {s.score}/{s.maxScore}
                  </b>
                </div>
              ) : null
            )}
          </div>
        ) : (
          <p className="empty">沒有其他未確認的考卷。</p>
        )}
      </div>
      {!watching && (job || (active && paper && !paper.confirmed) || ready) && (
        <footer>
          {job?.paused || (job && held) ? (
            held ? <p className="hint">全部 AI 已暫停</p> : <ResumeForm pane={index} />
          ) : (
            <>
              {active && ready && <p className="ready">改好了，沒問題就按 Return</p>}
              {active && paper && paper.status === 'pending' && !job && <p className="hint">還沒改。可以直接在右邊給分，或交給 AI</p>}
              <span className="spacer" />
              {paper && ready && (
                <button className={active ? 'primary' : ''} title="快速鍵 Return" onClick={onConfirm}>
                  確認，下一份
                </button>
              )}
            </>
          )}
        </footer>
      )}
    </section>
  )
}
