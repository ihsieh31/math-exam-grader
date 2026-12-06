import { useEffect, useState } from 'react'
import type { Exam, Question } from '../../shared/types'
import { api, pageUrl } from './api'
import { say } from './ui'

export default function AnswerKey({ exam }: { exam: Exam }) {
  const [draft, setDraft] = useState<Question[]>(exam.answerKey)
  const [dirty, setDirty] = useState(false)
  const [page, setPage] = useState(1)

  useEffect(() => {
    if (!dirty) setDraft(exam.answerKey)
  }, [exam.answerKey, dirty])

  const update = (i: number, patch: Partial<Question>) => {
    setDraft(draft.map((q, j) => (j === i ? { ...q, ...patch } : q)))
    setDirty(true)
  }
  const add = () => {
    const n = draft.length + 1
    setDraft([...draft, { id: String(n), label: `第${n}題`, maxScore: 0, answer: '', rubric: '' }])
    setDirty(true)
  }
  const save = async (confirmed: boolean) => {
    const ids = draft.map((q) => q.id.trim())
    if (ids.some((x) => !x) || new Set(ids).size !== ids.length) return say('每一題的代號不能空白，也不能重複', { caution: true })
    if (confirmed && draft.some((q) => !(q.maxScore > 0))) return say('每一題都要有配分', { caution: true })
    await api.setAnswerKey(draft.map((q) => ({ ...q, id: q.id.trim() })), confirmed)
    setDirty(false)
    say(confirmed ? '已確認答案配分，AI 可以開始改了' : '已存成草稿')
  }
  const total = draft.reduce((a, q) => a + (Number(q.maxScore) || 0), 0)

  return (
    <main className="key-view">
      <div className="key-page">
        <div className="key-tabs">
          {Array.from({ length: exam.answerPages }, (_, i) => (
            <button key={i} aria-pressed={page === i + 1} onClick={() => setPage(i + 1)}>
              解答卷第 {i + 1} 頁
            </button>
          ))}
        </div>
        <div className="viewport fit-width">
          <div className="sheet">
            <img src={pageUrl(exam.id, 'answer', page)} />
          </div>
        </div>
      </div>
      <section className="key-edit">
        <header>
          <h2>答案與配分</h2>
          <em className={exam.answerKeyConfirmed && !dirty ? 'done' : 'caution'}>{exam.answerKeyConfirmed && !dirty ? '已確認' : draft.length ? '等你確認' : '還沒建立'}</em>
          <span className="dim">
            {draft.length} 題・總分 {total}
          </span>
          <span className="spacer" />
          <button onClick={add}>新增題目</button>
          {dirty && <button onClick={() => save(false)}>存成草稿</button>}
          {exam.answerKeyConfirmed && !dirty ? (
            <button onClick={() => save(false)}>改回草稿</button>
          ) : (
            <button className="primary" onClick={() => save(true)} disabled={!draft.length}>
              確認答案配分
            </button>
          )}
        </header>
        {!draft.length && <p className="hint">還沒有答案配分。點「連接 AI」貼給 AI，它會先讀解答卷整理好送過來；也可以自己按「新增題目」。</p>}
        <div className="key-list">
          {draft.map((q, i) => (
            <div key={i} className="key-q">
              <div className="row">
                <label>
                  代號
                  <input value={q.id} onChange={(e) => update(i, { id: e.target.value })} />
                </label>
                <label>
                  名稱
                  <input value={q.label} onChange={(e) => update(i, { label: e.target.value })} />
                </label>
                <label>
                  配分
                  <input type="number" min={0} value={q.maxScore} onChange={(e) => update(i, { maxScore: Number(e.target.value) })} />
                </label>
                <button
                  className="danger"
                  onClick={() => {
                    setDraft(draft.filter((_, j) => j !== i))
                    setDirty(true)
                  }}
                >
                  刪除
                </button>
              </div>
              <label>
                標準答案
                <textarea rows={2} value={q.answer} onChange={(e) => update(i, { answer: e.target.value })} />
              </label>
              <label>
                部分給分標準
                <textarea rows={2} value={q.rubric} placeholder="例如：列式 2 分、計算 2 分、答案 1 分" onChange={(e) => update(i, { rubric: e.target.value })} />
              </label>
              <label className="inline-field">
                只寫答案、沒有過程時給
                <input
                  type="number"
                  min={0}
                  max={q.maxScore}
                  value={q.answerOnly ?? ''}
                  placeholder="沒規定"
                  onChange={(e) => update(i, { answerOnly: e.target.value === '' ? undefined : Number(e.target.value) })}
                />
                分<span className="dim">（空白：AI 遇到時會留疑問給你）</span>
              </label>
            </div>
          ))}
        </div>
      </section>
    </main>
  )
}
