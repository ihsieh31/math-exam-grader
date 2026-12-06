import { useState } from 'react'
import type { AppState, RuleLevel, RuleView } from '../../shared/types'
import { api } from './api'
import { say } from './ui'

const STATUS = { trial: '試行', established: '確立', disputed: '等你決定', suggested: '建議' }
const FROM = { teacher: '你說的', auto: '從你的修正整理', ai: 'AI 整理' }

/** 對所有 AI 說一句話。預設只用在這份考試 */
export function TellForm({ hasExam }: { hasExam: boolean }) {
  const [text, setText] = useState('')
  const [level, setLevel] = useState<RuleLevel>('exam')
  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!text.trim()) return
          api.tell(text.trim(), level).then(() => say(level === 'exam' ? '已記住，先試行。AI 改過但你還沒確認的考卷會重查' : '已記住，先試行。之後每份考試都會用'))
          setText('')
        }}
      >
        <input aria-label="告訴所有 AI" placeholder="例如：單位沒寫扣 1 分" value={text} onChange={(e) => setText(e.target.value)} />
        <button className="primary" disabled={!text.trim()}>
          送出
        </button>
      </form>
      <div className="seg small">
        <button type="button" aria-pressed={level === 'exam'} onClick={() => setLevel('exam')} disabled={!hasExam}>
          只用在這份考試
        </button>
        <button type="button" aria-pressed={level === 'general'} onClick={() => setLevel('general')}>
          所有考試都用
        </button>
      </div>
    </>
  )
}

function RuleRow({ r, onShow }: { r: RuleView; onShow(paperId: string): void }) {
  const [editing, setEditing] = useState<string | null>(null)
  const fix = r.disputes.find((d) => d.points !== undefined)?.points
  return (
    <div className={`rule ${r.status}`}>
      <div className="rule-head">
        <code>{r.id}</code>
        <em className={`st ${r.status}`}>{STATUS[r.status]}</em>
        {r.level === 'question' && <b>{r.where}</b>}
        <span className="dim">{FROM[r.from]}</span>
        <span className="spacer" />
        {r.used > 0 && (
          <span className="dim" title="AI 用了幾次、你確認沒改幾次、你改掉幾次">
            用了 {r.used} 次・你同意 {r.agreed}・改掉 {r.overridden}
          </span>
        )}
      </div>
      {editing === null ? (
        <p onDoubleClick={() => setEditing(r.text)} title="雙擊改寫">
          {r.text}
        </p>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (editing.trim() && editing !== r.text) api.ruleAction(r.id, 'text', editing)
            setEditing(null)
          }}
        >
          <input autoFocus value={editing} onChange={(e) => setEditing(e.target.value)} onBlur={() => setEditing(null)} />
        </form>
      )}
      {r.status === 'disputed' && (
        <div className="why">
          <p>AI 照這條改了之後，你把分數改掉了。這條先停用：</p>
          <ul>
            {r.disputes.map((d) => (
              <li key={d.key}>
                <button className="link" onClick={() => onShow(d.paperId)}>
                  {d.label}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {r.status === 'suggested' && <p className="why">{r.from === 'ai' ? '主控 AI 建議以後每份考試都用這條。你同意才會生效。' : '這一類錯誤在兩份考試都確立了同樣的原則，要不要以後每份考試都用？'}</p>}
      <div className="rule-acts">
        {r.status === 'disputed' && (
          <>
            <button className="primary" onClick={() => api.ruleAction(r.id, 'exception')}>
              那{r.disputes.length > 1 ? '幾' : '一'}份是例外，繼續用
            </button>
            {fix !== undefined && r.points !== undefined && <button onClick={() => api.ruleAction(r.id, 'adopt', fix)}>規則改成{fix === 0 ? '不扣分' : `扣 ${fix} 分`}</button>}
          </>
        )}
        {r.status === 'suggested' && (
          <button className="primary" onClick={() => api.ruleAction(r.id, 'accept')}>
            同意
          </button>
        )}
        {r.status === 'trial' && (
          <button title="不用等你確認三份，直接算確立" onClick={() => api.ruleAction(r.id, 'establish')}>
            直接確立
          </button>
        )}
        {r.level === 'exam' && r.status !== 'disputed' && (
          <button title="以後每份考試都用這條" onClick={() => api.ruleAction(r.id, 'general')}>
            所有考試都用
          </button>
        )}
        <button className="danger" onClick={() => api.ruleAction(r.id, 'delete').then(() => say(`已刪掉 ${r.id}`, { action: { label: '還原', run: () => api.getState().then((s) => s.learning.history[0] && api.restoreRules(s.learning.history[0].at)) } }))}>
          {r.status === 'suggested' ? '不要' : '刪掉'}
        </button>
      </div>
    </div>
  )
}

export default function Learn({ state, onShow }: { state: AppState; onShow(paperId: string): void }) {
  const { learning: v, activeExam: exam } = state
  const waiting = v.rules.filter((r) => r.status === 'disputed' || r.status === 'suggested')
  const rest = v.rules.filter((r) => r.status === 'trial' || r.status === 'established')
  const section = (title: string, level: RuleLevel, hint: string) => {
    const list = rest.filter((r) => r.level === level)
    return (
      <section>
        <h2>
          {title}
          <span>
            {list.length} / {v.limits[level]}
            {level === 'question' ? '（每題）' : ''}
          </span>
        </h2>
        {list.length === 0 && <p className="hint">{hint}</p>}
        {list.map((r) => (
          <RuleRow key={r.id} r={r} onShow={onShow} />
        ))}
      </section>
    )
  }
  return (
    <main className="learn">
      <div className="learn-main">
        {waiting.length > 0 && (
          <section>
            <h2>等你決定</h2>
            {waiting.map((r) => (
              <RuleRow key={r.id} r={r} onShow={onShow} />
            ))}
          </section>
        )}
        {section('題目細則', 'question', '你改分數並寫上原因，就會在同一題、同樣的錯誤開始試行。沒寫原因時，同樣的修正出現兩次才會試行。')}
        {section('這份考試的原則', 'exam', '同一類錯誤在兩題都有細則、扣的比例一致，而且和你確認過的考卷對得上，才會自動出現在這裡。你也可以直接告訴所有 AI。')}
        {section('所有考試都用的原則', 'general', '在兩份考試都確立的原則，會在「等你決定」問你要不要每份考試都用。')}
        <section>
          <h2>告訴所有 AI</h2>
          <TellForm hasExam={!!exam} />
        </section>
      </div>
      <aside className="learn-side">
        {exam && (
          <section>
            <h2>
              各題的修正率<span>你看過的考卷裡改了幾份</span>
            </h2>
            <table>
              <tbody>
                {v.questions.map((q) => (
                  <tr key={q.id}>
                    <td>{q.label}</td>
                    <td className="num">
                      {q.changed} / {q.seen}
                    </td>
                    <td>
                      <i className="bar" style={{ '--part': q.seen ? q.changed / q.seen : 0 } as React.CSSProperties} />
                    </td>
                    <td>{q.unstable ? <em className="caution">容易看錯</em> : q.stable ? <em className="done">穩定</em> : q.changed ? <em className="dim">改高 {q.up}・改低 {q.down}</em> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
        {v.observations.length > 0 && (
          <section>
            <h2>
              觀察到的事<span>證據還不夠，沒有交給 AI</span>
            </h2>
            <ul className="obs">
              {v.observations.map((o) => (
                <li key={o}>{o}</li>
              ))}
            </ul>
          </section>
        )}
        {v.history.length > 0 && (
          <section>
            <h2>最近的變動</h2>
            {v.history.map((h) => (
              <div className="row" key={h.at}>
                <span>
                  {h.label}
                  <em className="dim">{new Date(h.at).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' })}</em>
                </span>
                <button onClick={() => api.restoreRules(h.at).then((ok) => ok && say('已還原到這次變動之前'))}>還原到這之前</button>
              </div>
            ))}
          </section>
        )}
      </aside>
    </main>
  )
}
