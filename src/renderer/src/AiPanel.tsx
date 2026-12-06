import type { AppState } from '../../shared/types'
import { api, paperLabel } from './api'
import { jobText } from './Pane'
import { say } from './ui'
import { TellForm } from './Learn'

/** 複製說明並打開面板 */
export async function connect() {
  await api.copyGuide()
  document.getElementById('ai')!.showPopover()
}

export default function AiPanel({ state, onShow, onLearn }: { state: AppState; onShow(paperId: string): void; onLearn(): void }) {
  const { jobs, held, learning, activeExam: exam, settings } = state
  const working = jobs.length > 0
  const panes = Array.from({ length: settings.paneCount }, (_, i) => i + 1)
  const free = panes.find((p) => !jobs.some((j) => j.pane === p) && !state.seats.includes(p))
  const graded = exam?.papers.filter((p) => p.status === 'graded').length ?? 0
  return (
    <div popover="auto" id="ai" className="panel" aria-label="AI">
      {working ? (
        <section>
          <h2>
            正在改
            <span>
              {graded} / {exam?.papers.length ?? 0} 份
            </span>
          </h2>
          <i className="bar" style={{ '--part': exam?.papers.length ? graded / exam.papers.length : 0 } as React.CSSProperties} />
          {[...jobs]
            .sort((a, b) => a.pane - b.pane)
            .map((job) => {
              const paper = exam?.papers.find((p) => p.id === job.paperId)
              return (
                <div className="row" key={job.pane}>
                  <button
                    onClick={() => {
                      document.getElementById('ai')!.hidePopover()
                      onShow(job.paperId)
                    }}
                  >
                    <b>第 {job.pane} 格</b>
                    {paper ? paperLabel(paper) : job.paperId}
                    <em>{jobText(job, held)}</em>
                  </button>
                  {!held && <button onClick={() => (job.paused ? api.resumePane(job.pane, '') : api.pausePane(job.pane))}>{job.paused ? '繼續' : '暫停'}</button>}
                </div>
              )
            })}
        </section>
      ) : (
        <section>
          <h2>說明已複製</h2>
          <p>貼到你的 AI 工具（Claude Code、Codex、Gemini CLI…都可以），它會依你選的 {settings.paneCount} 格叫出 {settings.paneCount} 個 AI，一格一個。</p>
          <p>想用不同的 AI 工具或對話時，按每一格的「交給 AI」，分別貼上。</p>
        </section>
      )}
      <section>
        <h2>告訴所有 AI</h2>
        <TellForm hasExam={!!exam} />
        <p>
          現在有 {learning.rules.filter((r) => r.status === 'trial' || r.status === 'established').length} 條規則在用
          {learning.waiting > 0 && `，${learning.waiting} 條等你決定`}。
        </p>
      </section>
      <button
        onClick={() => {
          document.getElementById('ai')!.hidePopover()
          onLearn()
        }}
      >
        看全部規則
      </button>
      {working && free && <button onClick={() => api.copyGuide(free).then(() => say(`說明已複製。貼到一個新的 AI 對話，它就會負責第 ${free} 格`))}>讓另一個 AI 做第 {free} 格</button>}
      <section>
        <p className="mono" title="AI 用的指令">{state.command}</p>
      </section>
    </div>
  )
}
