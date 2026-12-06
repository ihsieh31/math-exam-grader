import type { AppState } from '../../shared/types'
import { api } from './api'
import { say } from './ui'

export default function ExamMenu({ state, onNew }: { state: AppState; onNew(): void }) {
  const close = () => document.getElementById('exams')!.hidePopover()
  return (
    <div popover="auto" id="exams" className="panel left" aria-label="考試">
      <section>
        <h2>考試</h2>
        {state.exams.length === 0 && <p>還沒有考試。</p>}
        {state.exams.map((e) => (
          <div className="row" key={e.id}>
            <button
              aria-pressed={e.id === state.settings.activeExamId}
              onClick={async () => {
                if (!(await api.setActiveExam(e.id))) return say('AI 還在改目前的考試，先讓它們停下來再換', { caution: true })
                close()
              }}
            >
              <b>{e.name}</b>
              <em>
                已改 {e.graded}/{e.total}・確認 {e.confirmed}
              </em>
            </button>
            <button className="danger" onClick={() => api.deleteExam(e.id)}>
              刪除
            </button>
          </div>
        ))}
      </section>
      <button
        onClick={() => {
          close()
          onNew()
        }}
      >
        新增考試…
      </button>
    </div>
  )
}
