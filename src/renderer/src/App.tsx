import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import type { AppState, Exam, PaneCount, Paper } from '../../shared/types'
import { api, paperLabel } from './api'
import Pane from './Pane'
import Sidebar from './Sidebar'
import Browser from './Browser'
import AnswerKey from './AnswerKey'
import AiPanel, { connect } from './AiPanel'
import Learn from './Learn'
import ExamMenu from './ExamMenu'
import NewExam from './NewExam'
import { drawSpec } from './draw'
import { importExam } from './importer'
import { IconButton, Keys, Messages, morph, say } from './ui'

type Mode = 'browse' | 'panes' | 'key' | 'learn'
/** 自己看的格子，只在單格放大時出現 */
const OWN = 0
const ORDER = { low: 0, medium: 1, high: 2 }

const isTyping = (el: Element | null) => !!el && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement)

/** 等老師確認的考卷。有疑問的、重查後改過的、容易看錯的題目沒拿滿分的、沒把握的排前面 */
function reviewList(exam: Exam, busy: string[], shaky: string[] = []): Paper[] {
  const changed = (p: Paper) => Number(p.scores.some((s) => s.by === 'ai' && !!s.prev))
  const risky = (p: Paper) => Number(p.scores.some((s) => s.by === 'ai' && s.score < s.maxScore && shaky.includes(s.questionId)))
  return exam.papers
    .filter((p) => p.status === 'graded' && !p.confirmed && !busy.includes(p.id))
    .sort((a, b) => Number(!!b.doubt) - Number(!!a.doubt) || changed(b) - changed(a) || risky(b) - risky(a) || ORDER[a.confidence ?? 'high'] - ORDER[b.confidence ?? 'high'] || a.page - b.page)
}

export default function App() {
  const [state, setState] = useState<AppState | null>(null)
  const [mode, setMode] = useState<Mode>('panes')
  const [solo, setSolo] = useState(false)
  const [active, setActive] = useState(1)
  const [slots, setSlots] = useState<Record<number, string | null>>({})
  const [fit, setFit] = useState<'page' | 'width'>('page')
  const [picked, setPicked] = useState<string | null>(null)
  const [reviewing, setReviewing] = useState(false)
  const [showNew, setShowNew] = useState(false)
  /** 剛按確認、畫面還沒收到更新的考卷 */
  const justConfirmed = useRef(new Set<string>())

  useEffect(() => {
    api.getState().then(setState)
    const offs = [
      api.onState(setState),
      api.onDraw((id, spec) =>
        drawSpec(spec)
          .then((b) => api.drawn(id, b))
          .catch((e) => api.drawn(id, null, String(e)))
      ),
      api.onImport((id, req) => {
        say(`AI 正在建立考試「${req.name}」…`)
        importExam(req.name, req.student, req.answer, (t) => say(t))
          .then((r) => {
            api.imported(id, r)
            setMode('panes')
            say(`已建立考試「${req.name}」：${r.students} 份考卷${r.dups ? `，其中 ${r.dups} 份是重複掃描` : ''}`, { caution: r.dups > 0 })
          })
          .catch((e) => api.imported(id, null, e instanceof Error ? e.message : String(e)))
      })
    ]
    const invited = (e: Event) => say(`說明已複製。貼到一個新的 AI 對話，它就會負責第 ${(e as CustomEvent).detail} 格`)
    addEventListener('invited', invited)
    return () => {
      offs.forEach((f) => f())
      removeEventListener('invited', invited)
    }
  }, [])

  const exam = state?.activeExam ?? null
  const jobs = state?.jobs ?? []
  const held = state?.held ?? false
  const n = state?.settings.paneCount ?? 4
  const busy = jobs.flatMap((j) => [j.paperId, ...(j.upcoming ? [j.upcoming] : [])])
  const shaky = state?.learning.questions.filter((q) => q.unstable).map((q) => q.id) ?? []

  // 每一格顯示的考卷：有 AI 就是 AI 在改的，沒有就是老師選的，或自動補上待確認、待改的
  const indexes = [...Array.from({ length: n }, (_, i) => i + 1), OWN]
  const views: Record<number, Paper | null> = {}
  if (exam) {
    const shown: string[] = [...busy]
    const find = (id: string | null | undefined) => (id ? (exam.papers.find((p) => p.id === id) ?? null) : null)
    for (const i of indexes) {
      const job = jobs.find((j) => j.pane === i)
      const chosen = job ? find(job.paperId) : find(slots[i])
      if (chosen) {
        views[i] = chosen
        shown.push(chosen.id)
      }
    }
    const left = [...reviewList(exam, shown, shaky), ...exam.papers.filter((p) => p.status === 'pending' && !shown.includes(p.id))]
    for (const i of indexes) {
      if (i in views || i === OWN) continue
      const next = left.find((p) => !shown.includes(p.id)) ?? null
      views[i] = next
      if (next) shown.push(next.id)
    }
    views[OWN] ??= null
  }
  const current = views[active] ?? null
  const activeJob = jobs.find((j) => j.pane === active)

  // 老師正在看的考卷，AI 不要拿走。不在批改畫面、或老師要求重改這一份時，就讓給 AI
  const mine = mode === 'panes' && current && !activeJob && !current.regradeNote ? current.id : null
  useEffect(() => {
    api.using(mine)
  }, [mine])

  useEffect(() => {
    if (active > n) setActive(1)
  }, [n, active])

  const focus = (i: number) => {
    setActive(i)
    setPicked(null)
  }

  const show = (paperId: string, toSolo = false) => {
    if (!exam) return
    setMode('panes')
    const at = indexes.find((i) => views[i]?.id === paperId)
    if (at !== undefined) {
      if (at === OWN || toSolo) setSolo(true)
      return focus(at)
    }
    const isFree = (i: number) => i !== OWN && !jobs.some((j) => j.pane === i)
    const pane = isFree(active) ? active : (indexes.find(isFree) ?? OWN)
    setSlots((s) => ({ ...s, [pane]: paperId }))
    if (pane === OWN || toSolo) setSolo(true)
    focus(pane)
  }

  const setPanes = (count: PaneCount) => {
    const out = jobs.filter((j) => j.pane > count).map((j) => j.pane)
    if (out.length) return say(`第 ${out.join('、')} 格還有 AI 在改，先讓它停下來再減少格數`, { caution: true })
    morph(() => {
      setMode('panes')
      setSolo(false)
      if (active === OWN || active > count) focus(1)
    })
    api.setPaneCount(count)
  }

  const step = (by: 1 | -1) => {
    if (!exam || !current) return
    if (activeJob) return say('這一格有 AI 在改，先暫停才能換考卷', { caution: true })
    const others = indexes.filter((i) => i !== active).map((i) => views[i]?.id)
    const list = exam.papers
    for (let i = list.findIndex((p) => p.id === current.id) + by; list[i]; i += by) {
      if (!busy.includes(list[i]!.id) && !others.includes(list[i]!.id)) return setSlots((s) => ({ ...s, [active]: list[i]!.id }))
    }
    say(by > 0 ? '這是最後一份' : '這是第一份')
  }

  const review = () => {
    if (!exam) return
    const list = reviewList(exam, busy, shaky)
    const next = reviewing ? list.find((p) => p.id !== current?.id) : list[0]
    if (!next) return say(list.length ? '這就是最後一份待確認的' : '目前沒有待確認的 AI 成果')
    setReviewing(true)
    morph(() => show(next.id, true))
  }

  const confirm = (i: number) => {
    const paper = views[i]
    if (!exam || !paper) return
    const job = jobs.find((j) => j.paperId === paper.id)
    if (job && !job.paused && !job.upcoming) return say('AI 還在改這一份', { caution: true })
    if (paper.status !== 'graded') return say('還有題目沒給分', { caution: true })
    api.confirm(paper.id, true)
    justConfirmed.current.add(paper.id)
    setTimeout(() => justConfirmed.current.delete(paper.id), 3000)
    if (!job) {
      // 放大看一格時，其他格子藏起來了，不用避開它們的考卷
      const shownIds = solo ? [] : indexes.map((k) => views[k]?.id)
      const pool = reviewing ? reviewList(exam, busy, shaky) : [...reviewList(exam, busy, shaky), ...exam.papers.filter((p) => p.status === 'pending')]
      const next = pool.find((p) => p.id !== paper.id && !justConfirmed.current.has(p.id) && !shownIds.includes(p.id)) ?? null
      setSlots((s) => ({ ...s, [i]: next?.id ?? null }))
      if (reviewing && !next) {
        setReviewing(false)
        morph(() => setSolo(false))
        say('待確認的都看完了')
        return
      }
    }
    say(`已確認 ${paperLabel(paper)}`, {
      action: {
        label: '回去改',
        run: () => {
          api.confirm(paper.id, false)
          show(paper.id)
        }
      }
    })
  }

  const run = useRef((_: string) => {})
  useLayoutEffect(() => {
    run.current = (cmd: string) => {
      switch (cmd) {
        case 'browse':
          return morph(() => setMode(mode === 'browse' ? 'panes' : 'browse'))
        case 'one':
          return setPanes(1)
        case 'four':
          return setPanes(4)
        case 'eight':
          return setPanes(8)
        case 'key':
          return exam && setMode(mode === 'key' ? 'panes' : 'key')
        case 'learn':
          return setMode(mode === 'learn' ? 'panes' : 'learn')
        case 'prev':
          return step(-1)
        case 'next':
          return step(1)
        case 'review':
          return review()
        case 'connect':
          return void connect()
        case 'hold':
          return jobs.length || held ? api.hold(!held) : say('現在沒有 AI 在工作')
        case 'keys':
          return document.getElementById('keys')!.showPopover()
        case 'export':
          return exam ? void api.exportExcel() : undefined
        case 'newExam':
          return setShowNew(true)
        case 'dataDir':
          return void api.openDataDir()
      }
    }
  })
  useEffect(() => api.onMenu((cmd) => run.current(cmd)), [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (mode !== 'panes' || e.metaKey || e.ctrlKey || e.isComposing || document.querySelector(':popover-open') || showNew) return
      if (isTyping(document.activeElement)) return
      const key = e.code.startsWith('Key') ? e.code.slice(3) : e.key
      if (key === 'Enter') {
        if ((e.target as Element).closest?.('button')) return
        if (!e.repeat) confirm(active)
      } else if (key === 'ArrowLeft' || key === 'ArrowRight') step(key === 'ArrowLeft' ? -1 : 1)
      else if (key === 'Z') setFit(fit === 'page' ? 'width' : 'page')
      else if (key === 'Escape') setPicked(null)
      else return
      e.preventDefault()
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  })

  if (!state) return <div className="loading" />

  const confirmed = exam?.papers.filter((p) => p.confirmed).length ?? 0
  const total = exam?.papers.length ?? 0
  const toReview = exam ? reviewList(exam, busy, shaky).length : 0
  const shownPanes = solo ? [active] : Array.from({ length: n }, (_, i) => i + 1)
  const MODES: [string, string, string][] = [
    ['browse', '瀏覽', '⌘1'],
    ['1', '1 格', '⌘2'],
    ['4', '4 格', '⌘3'],
    ['8', '8 格', '⌘4']
  ]
  const modeOn = (k: string) => (k === 'browse' ? mode === 'browse' : mode === 'panes' && Number(k) === n)

  return (
    <div className="app" onMouseDown={(e) => (e.target as Element).closest('button') && e.preventDefault()}>
      <header className="toolbar">
        <div className="tools">
          <div className="modes">
            {MODES.map(([k, name, key]) => (
              <button key={k} aria-pressed={modeOn(k)} title={key} disabled={!exam && k === 'browse'} onClick={() => (k === 'browse' ? run.current('browse') : setPanes(Number(k) as PaneCount))}>
                {name}
              </button>
            ))}
          </div>
          {mode === 'panes' && exam && (
            <>
              <IconButton icon="prev" title="上一份　←" onClick={() => step(-1)} />
              <IconButton icon="next" title="下一份　→" onClick={() => step(1)} />
            </>
          )}
          <button className="exam-btn" popoverTarget="exams" title="換考試或新增考試">
            {exam?.name ?? '選擇考試'}
            <span className="chev">▾</span>
          </button>
        </div>
        <Messages />
        <div className="tools">
          {exam && (
            <span className="count" title="老師確認過的份數">
              {confirmed} / {total} 份
              <i className="bar" style={{ '--part': total ? confirmed / total : 0 } as CSSProperties} />
            </span>
          )}
          {toReview > 0 && (
            <button onClick={review} title="檢查 AI 的成果　⌘J">
              檢查 AI 的成果<em className="badge">{toReview}</em>
            </button>
          )}
          {exam && (
            <button aria-pressed={mode === 'key'} onClick={() => run.current('key')} title="⌘K">
              答案配分{!exam.answerKeyConfirmed && <i className="dot" />}
            </button>
          )}
 <button aria-pressed={mode === 'learn'} onClick={() => run.current('learn')} title="AI 學到的規則　⌘L">
            規則{state.learning.waiting > 0 && <em className="badge warn">{state.learning.waiting}</em>}
          </button>
          {(jobs.length > 0 || held) && (
            <button className={held ? 'primary' : ''} title="⌘." onClick={() => api.hold(!held)}>
              {held ? '繼續全部 AI' : '暫停全部 AI'}
            </button>
          )}
          {jobs.length > 0 ? (
            <button popoverTarget="ai">
              <i className={`pulse${held ? ' still' : ''}`} />
              {jobs.length} 個 AI
            </button>
          ) : (
            <button onClick={() => void connect()} disabled={!exam}>
              連接 AI
            </button>
          )}
          <button title="⌘E" disabled={!exam} onClick={() => api.exportExcel()}>
            匯出
          </button>
        </div>
      </header>

      {mode === 'learn' ? (
        <Learn state={state} onShow={(id) => morph(() => show(id, true))} />
      ) : !exam ? (
        <div className="welcome">
          <h1>數學考卷批改</h1>
          <p>先新增一份考試：選擇全班的掃描 PDF（每人一頁，上面有手寫姓名和座號）和解答卷 PDF。</p>
          <button className="primary" onClick={() => setShowNew(true)}>
            新增考試
          </button>
          {state.exams.length > 0 && <button popoverTarget="exams">打開以前的考試</button>}
        </div>
      ) : mode === 'browse' ? (
        <Browser exam={exam} busy={busy} current={current?.id ?? null} onOpen={(id) => morph(() => show(id, true))} />
      ) : mode === 'key' ? (
        <AnswerKey exam={exam} />
      ) : (
        <main className="workspace">
          <div className={`panes n${solo ? 1 : n}`}>
            {shownPanes.map((i) => (
              <Pane
                key={i}
                index={i}
                exam={exam}
                paper={views[i] ?? null}
                job={jobs.find((j) => j.pane === i)}
                held={held}
                active={i === active}
                solo={solo}
                taken={state.seats.includes(i)}
                fit={solo || n === 1 ? fit : 'page'}
                picked={picked}
                onFocus={() => focus(i)}
                onPick={setPicked}
                onConfirm={() => confirm(i)}
                onToggleSolo={() =>
                  morph(() => {
                    if (solo && active === OWN) focus(1)
                    setSolo(!solo)
                    setReviewing(false)
                  })
                }
              />
            ))}
          </div>
          <Sidebar exam={exam} paper={current} job={activeJob} learning={state.learning} picked={picked} onPick={setPicked} />
        </main>
      )}
      <ExamMenu state={state} onNew={() => setShowNew(true)} />
      <AiPanel state={state} onShow={(id) => morph(() => show(id))} onLearn={() => setMode('learn')} />
      <Keys />
      {showNew && <NewExam onClose={() => setShowNew(false)} />}
    </div>
  )
}
