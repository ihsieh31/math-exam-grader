import fs from 'node:fs'
import { nativeImage } from 'electron'
import type { Store } from './store'
import { totalOf } from './store'
import { cited, fixesOf, Learner, LIMITS, NEAR } from './learn'
import { ERROR_TYPES, type Box, type Deduction, type DrawSpec, type ErrorType, type Exam, type JobView, type Paper, type Question, type QuestionScore, type Rule, type RuleLevel, type RuleView } from '../shared/types'

export interface ImportResult {
  id: string
  students: number
  answers: number
  dups: number
}

export interface Reply {
  text: string
  images?: { name: string; title: string; jpeg: Buffer }[]
  failed?: boolean
}
type Images = NonNullable<Reply['images']>
type IsThere = () => boolean

/** 指令最多等這麼久，才不會超過 agent 工具的時限 */
const WAIT = 90_000
/** 這麼久沒有動靜就當作 AI 已經離開 */
const GONE = 10 * 60_000
/** 有新的 AI 在等格子時，提早收回閒置的格子 */
const IDLE = 5 * 60_000
const QUIET = 3 * 60_000
/** AI 沒有考卷可改時，位子替它留這麼久 */
const SEAT = 2 * 60_000
const FIXES = 3
/** 尺規橫向的格數 */
export const UNITS = 20

interface Task {
  paperId: string
  task: 'grade' | 'recheck' | 'regrade'
}

interface Job extends Task {
  pane: number
  stage: string
  paused: boolean
  /** 暫停當下的分數，用來告訴 AI 老師改了什麼 */
  before: QuestionScore[] | null
  /** 繼續之後要先交代給 AI 的事 */
  notice: string
  /** 老師新增的規則，附在下一個回覆 */
  news: string[]
  seen: number
  quiet: boolean
  /** 先發給 AI 的下一份。AI 動到它之前，格子繼續顯示剛改好的這一份 */
  upcoming: Task | null
  /** 剛交出去的上一份 */
  last: Task | null
  /** 這個 AI 看過的修正範例和答案配分 */
  known: string[]
}

class Refused extends Error {}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const lines = (...parts: (string | false | 0 | undefined | null)[]) => parts.filter(Boolean).join('\n')
/** 題號寫法不用完全相同，「第 1 題」也能對到 1 */
const plain = (s: string) => s.normalize('NFKC').replace(/\s|^第|題$/g, '').toLowerCase()
const CONF: Record<string, 'high' | 'medium' | 'low'> = { high: 'high', medium: 'medium', low: 'low', 高: 'high', 中: 'medium', 低: 'low' }
/** 一次最多給 AI 看幾個老師修正過的例子 */
const CASES = 8
const STATUS_TEXT = { trial: '試行', established: '確立', disputed: '等老師決定', suggested: '建議中' }
/** 扣分種類的寫法不用完全相同，「計算錯誤」也能對到「計算」 */
const typeOf = (v: unknown): ErrorType | undefined => {
  const t = String(v ?? '').normalize('NFKC').replace(/\s|錯誤$|錯$/g, '')
  return ERROR_TYPES.find((x) => x === t)
}
const isNumbers = (v: unknown, n: number): v is number[] => Array.isArray(v) && v.length === n && v.every((x) => Number.isFinite(x))

export class Agent {
  jobs: Job[] = []
  held = false
  /** 每一格的 AI 最後一次來的時間 */
  private seats: number[] = Array(8).fill(0)
  /** 老師正在看的考卷，AI 不要拿走 */
  using: string | null = null
  private aspects = new Map<string, number>()
  readonly learner: Learner

  constructor(
    private store: Store,
    private draw: (spec: DrawSpec) => Promise<Buffer>,
    private callUser: (title: string, body: string) => void,
    private guide: () => string,
    private importExam: (name: string, student: string, answer: string) => Promise<ImportResult>
  ) {
    this.learner = new Learner(store)
  }

  // ---------- 給畫面看 ----------
  view(): JobView[] {
    return this.jobs.map((j) => ({ pane: j.pane, paperId: j.paperId, task: j.task, stage: j.stage, paused: j.paused, quiet: j.quiet, upcoming: j.upcoming?.paperId ?? null }))
  }
  seatsTaken(): number[] {
    return this.seats.map((t, i) => (Date.now() - t < SEAT ? i + 1 : 0)).filter(Boolean)
  }

  private changed() {
    this.store.changed()
  }
  private exam(): Exam {
    const exam = this.store.exam()
    if (!exam) throw new Refused('老師還沒在 App 裡選考試。請老師先新增或選一份考試，再執行一次同樣的指令。')
    return exam
  }
  private paper(id: string): Paper {
    const p = this.exam().papers.find((x) => x.id === id)
    if (!p) throw new Refused(`沒有「${id}」這份考卷。`)
    return p
  }
  private jobOn(paperId: string) {
    return this.jobs.find((j) => j.paperId === paperId)
  }
  private patch(job: Job, next: Partial<Job>): Job {
    Object.assign(job, next)
    this.changed()
    return job
  }
  busy(): string[] {
    return this.jobs.flatMap((j) => [j.paperId, ...(j.upcoming ? [j.upcoming.paperId] : [])])
  }
  private isTaken = (pane: number) => this.jobs.some((j) => j.pane === pane) || Date.now() - this.seats[pane - 1] < SEAT

  // ---------- 老師在 App 裡的操作 ----------
  pausePane(pane: number) {
    const job = this.jobs.find((j) => j.pane === pane)
    if (job) this.pause(job.paperId)
  }

  pause(paperId: string) {
    const job = this.jobOn(paperId)
    if (job && !job.paused) this.patch(job, { paused: true, before: structuredClone(this.store.paper(paperId)?.scores ?? []) })
  }

  /** 老師要改 AI 正在改的考卷時先暫停 */
  touch(paperId: string) {
    this.pause(paperId)
  }

  resume(pane: number, reason: string) {
    const job = this.jobs.find((j) => j.pane === pane)
    if (!job) return
    const edited = this.edited(job)
    this.patch(job, { paused: false, before: null, notice: lines(job.notice, edited.text, reason && `老師說：${reason}`), seen: Date.now(), quiet: false })
    // 原因只記在老師改過的那幾題。沒改分數時，這句話只交代給這一格的 AI，不變成規則
    if (reason && edited.questions.length) this.explain(job.paperId, edited.questions, reason)
  }

  hold(held: boolean) {
    this.held = held
    for (const j of this.jobs) Object.assign(j, { seen: Date.now(), quiet: false })
    this.changed()
  }

  /** 暫停期間老師改了什麼 */
  private edited(job: Job): { text: string; questions: string[] } {
    const paper = this.store.paper(job.paperId)
    if (!job.before || !paper) return { text: '', questions: [] }
    const key = this.exam().answerKey
    const label = (id: string) => key.find((q) => q.id === id)?.label ?? id
    const changed = paper.scores.filter((s) => {
      const b = job.before!.find((x) => x.questionId === s.questionId)
      return !b || b.score !== s.score || b.by !== s.by
    })
    if (!changed.length) return { text: '', questions: [] }
    return {
      text: `老師改了 ${paper.id}：${changed.map((s) => `${label(s.questionId)} 改成 ${s.score} 分${s.fix?.type ? `（「${s.fix.type}」改成扣 ${s.fix.points} 分）` : ''}`).join('、')}。這些題目不要再動。`,
      questions: changed.map((s) => s.questionId)
    }
  }

  // ---------- 學習 ----------
  private ruleLine(r: RuleView | Rule, exam: Exam | null): string {
    const v = 'status' in r ? r : this.learner.toView(r, exam)
    return `[${v.id}${v.status === 'trial' ? ' 試行' : ''}] ${v.level === 'question' ? `${v.where}：` : ''}${v.text}`
  }

  /** 新規則生效：正在改的 AI 下一步就收到，對得上的考卷標成重查 */
  private announce(rule: Rule, except: string, dir?: 'up' | 'down', recheck = true) {
    const exam = this.store.exam()
    if (!exam || rule.suggested) return
    const line = this.ruleLine(rule, exam)
    for (const j of this.jobs) if (j.paperId !== except) j.news.push(line)
    if (!recheck) return
    const hits = this.learner.targets(rule, exam, except, dir)
    for (const [p, qs] of hits) {
      const had = p.recheck ?? []
      p.recheck = had.includes('*') || qs.includes('*') ? ['*'] : [...new Set([...had, ...qs])]
    }
    if (hits.length) this.store.saveExam(exam)
  }

  /** 老師改了東西之後，看看有沒有規則可以建立。只有證據夠的才會 */
  learn(except = '') {
    const exam = this.store.exam()
    if (!exam) return
    for (const rule of this.learner.derive(exam)) {
      const dir = rule.level === 'question' ? fixesOf(exam).find((f) => f.s.questionId === rule.questionId && f.type === rule.type)?.dir : undefined
      this.announce(rule, except, dir)
    }
    this.changed()
  }

  /** 老師說了為什麼這樣改：只在同一題、同一類錯誤生效 */
  explain(paperId: string, questionIds: string[], reason: string) {
    const exam = this.store.exam()
    const paper = this.store.paper(paperId)
    if (!exam || !paper) return
    for (const s of this.store.explain(paperId, questionIds, reason)) {
      // 分不出是哪一類錯誤的，把老師的話原樣記成這一題的細則
      if (s.fix?.type || !s.was) continue
      const key = `t:${exam.id}:${paperId}:${s.questionId}`
      const text = `${reason}（例：${paper.id} AI 給 ${s.was.score} 分，老師給 ${s.score} 分）`
      const known = this.store.rules.find((r) => r.key === key)
      if (known) this.store.updateRule(known.id, { text, reason }, '修改題目細則')
      else this.announce(this.store.addRule({ level: 'question', questionId: s.questionId, text, reason, from: 'teacher', key }, '新增題目細則'), paperId, s.score > s.was.score ? 'up' : 'down')
    }
    this.learn(paperId)
  }

  /** 老師對所有 AI 說的話，或主控 AI 整理出來的規則 */
  tell(text: string, level: RuleLevel, from: Rule['from'], questionId?: string): Rule | null {
    const t = text.trim()
    if (!t) return null
    const exam = this.store.exam()
    const lv: RuleLevel = exam ? level : 'general'
    const known = this.store.rulesFor(exam?.id).find((r) => r.text === t && r.level === lv && r.questionId === questionId)
    if (known) return known
    // AI 寫的通用原則只是建議，要老師同意才生效
    const rule = this.store.addRule({ level: lv, questionId, text: t, from, suggested: from === 'ai' && lv === 'general' ? true : undefined }, `新增${lv === 'question' ? '題目細則' : lv === 'exam' ? '考試原則' : '通用原則'}`)
    // 老師明講的會回頭重查；AI 寫的整份考試原則只用在之後的考卷
    this.announce(rule, '', undefined, from === 'teacher' || lv === 'question')
    this.changed()
    return rule
  }

  /** 老師確認了這一份。AI 已經拿到下一份時，換到下一份 */
  release(paperId: string) {
    const job = this.jobOn(paperId)
    if (!job) return
    if (!job.upcoming) return this.drop(paperId)
    this.patch(this.advance(job), { notice: lines(job.notice, this.edited(job).text) })
  }

  /** 收掉已經離開的 AI，那一格就能給別人用 */
  expire(limit = GONE) {
    if (this.held) return
    const before = this.jobs.length
    this.jobs = this.jobs.filter((j) => j.paused || Date.now() - j.seen < limit)
    let changed = this.jobs.length !== before
    for (const j of this.jobs) {
      const quiet = !j.paused && Date.now() - j.seen > QUIET
      if (quiet !== j.quiet) {
        j.quiet = quiet
        changed = true
      }
    }
    if (!changed) return
    this.changed()
    const exam = this.store.exam()
    if (!this.jobs.length && exam?.papers.some((p) => p.status === 'pending')) this.callUser('AI 停下來了', '到它的對話看看，說「繼續」就會接著改。')
  }

  private drop(paperId: string) {
    this.jobs = this.jobs.filter((j) => j.paperId !== paperId)
    this.changed()
  }

  // ---------- AI 的指令 ----------
  async run([command = '', ...args]: string[], isThere: IsThere): Promise<Reply> {
    try {
      const [paperId = '', ...rest] = args
      switch (command) {
        case 'next':
          return await this.join(args[0], isThere)
        case 'view':
          return await this.zoom(paperId, rest.map(Number), isThere)
        case 'score':
          return await this.score(paperId, rest.join(' '), isThere)
        case 'done':
          return await this.done(paperId, rest.join(' '), isThere)
        case 'again':
          return await this.again(paperId, isThere)
        case 'key':
          return await this.key(args.join(' '))
        case 'rule':
          return this.ruleCommand(args)
        case 'forget': {
          const text = args.join(' ').trim()
          const exam = this.store.exam()
          const rule = this.store.rulesFor(exam?.id).find((r) => r.id.toLowerCase() === text.toLowerCase() || r.text === text)
          if (!rule) throw new Refused(`沒有這條規則。寫代號就可以，例如 forget R3。現在的規則：\n${this.rulesText() || '沒有'}`)
          if (rule.from === 'teacher') throw new Refused(`${rule.id} 是老師寫的，或是從老師說的原因來的，AI 不能刪。請老師在 App 的「規則」頁處理。`)
          this.store.removeRule(rule.id, `AI 刪除 ${rule.id}`)
          return { text: `已刪掉 ${rule.id}。` }
        }
        case 'new':
          return await this.newExam(args)
        case 'panes':
          return this.panes(args[0])
        case 'learn':
          return { text: this.learnReport() }
        case 'status':
          return { text: this.status() }
        case 'help':
          return { text: this.guide() }
        default:
          throw new Refused('可用的指令：next、score、view、done、again、new、panes、key、learn、rule、forget、status、help（重看完整說明）')
      }
    } catch (e) {
      if (e instanceof Refused) return { text: e.message, failed: true }
      throw e
    }
  }

  /** 主控 AI 用老師給的 PDF 建立考試 */
  private async newExam(args: string[]): Promise<Reply> {
    const usage = '寫法：new "考試名稱" "學生考卷.pdf 的完整路徑" "解答卷.pdf 的完整路徑"'
    const [name = '', student = '', answer = ''] = args
    if (!name.trim() || !student || !answer) throw new Refused(usage)
    if (this.jobs.length) throw new Refused('還有 AI 在改目前的考試，等它們停下來再建立新的考試。')
    for (const f of [student, answer]) {
      if (!f.startsWith('/')) throw new Refused(`「${f}」要寫完整路徑（從 / 開始）。${usage}`)
      if (!fs.existsSync(f)) throw new Refused(`找不到檔案「${f}」。請向老師確認檔案位置。`)
      if (!/\.pdf$/i.test(f)) throw new Refused(`「${f}」不是 PDF。`)
    }
    let r: ImportResult
    try {
      r = await this.importExam(name.trim(), student, answer)
    } catch (e) {
      throw new Refused(`PDF 轉換失敗：${e instanceof Error ? e.message : String(e)}`)
    }
    return {
      text: lines(
        `已建立考試「${name.trim()}」，App 現在選的就是它：學生考卷 ${r.students} 頁（一頁一份）、解答卷 ${r.answers} 頁。`,
        r.dups > 0 && `其中 ${r.dups} 份和別份是同一張圖（重複掃描），老師會處理，照樣改就好。`,
        `App 現在是 ${this.store.settings.paneCount} 格。接著執行 key 讀解答卷、送出答案配分。`
      )
    }
  }

  /** 主控 AI 照老師說的設定格數 */
  private panes(arg = ''): Reply {
    const n = Number(arg)
    if (n !== 1 && n !== 4 && n !== 8) throw new Refused('格數只能是 1、4 或 8，例如 panes 4')
    const out = this.jobs.filter((j) => j.pane > n).map((j) => j.pane)
    if (out.length) throw new Refused(`第 ${out.join('、')} 格還有 AI 在改，等它們停下來再減少格數。`)
    this.store.setPaneCount(n)
    return { text: `App 改成 ${n} 格了，要開 ${n} 個子代理，格子是 1 到 ${n}。` }
  }

  /** 主控 AI 整理出來的規則。一律從試行開始 */
  private ruleCommand(args: string[]): Reply {
    const exam = this.exam()
    const usage = '寫法：rule 題目代號 "只用在這一題的細則"；rule "整份考試的原則"；rule 通用 "跨考試的原則（要老師同意才生效）"'
    const [first = '', ...rest] = args
    const q = rest.length ? exam.answerKey.find((x) => x.id === first || plain(x.id) === plain(first) || plain(x.label) === plain(first)) : undefined
    const level: RuleLevel = q ? 'question' : first === '通用' ? 'general' : 'exam'
    const text = (level === 'exam' ? args : rest).join(' ').trim()
    if (!text) throw new Refused(usage)
    // 老師看過不少、都沒改的題目，不讓 AI 自己加細則
    const st = q && this.learner.questionStats(exam).find((x) => x.id === q.id)
    if (st?.stable) throw new Refused(`${q!.label} 老師看過 ${st.seen} 份都沒改，表示現在的改法是對的，不需要新的細則。`)
    const have = this.store.rulesFor(exam.id).filter((r) => r.level === level && !r.suggested && (level !== 'question' || r.questionId === q!.id)).length
    if (have >= LIMITS[level]) {
      throw new Refused(`${level === 'question' ? q!.label : level === 'exam' ? '這份考試' : '通用原則'}已經有 ${have} 條，上限是 ${LIMITS[level]} 條。先把意思重複的合併成一條（forget 舊的、rule 新的），再加。`)
    }
    const rule = this.tell(text, level, 'ai', q?.id)!
    if (rule.suggested) return { text: `已記成建議 ${rule.id}。通用原則要老師在 App 的「規則」頁同意才會生效，請告訴老師。` }
    return { text: `已記成 ${rule.id}，先試行。${level === 'question' ? `${q!.label} 還沒確認的考卷會重查這一題。` : '之後改的考卷會套用。'}老師確認 3 份沒改才算確立；被老師改掉就會停用，等老師決定。` }
  }

  /** 給 AI 看的規則：只有試行和確立的。題目細則跟著題目，原則另外列 */
  private rulesText(): string {
    const exam = this.store.exam()
    if (!exam) return ''
    const rules = this.learner.active(exam)
    const stats = this.learner.questionStats(exam)
    const out: string[] = []
    for (const q of exam.answerKey) {
      const st = stats.find((x) => x.id === q.id)
      const mine = rules.filter((r) => r.level === 'question' && r.questionId === q.id).map((r) => `  - [${r.id}${r.status === 'trial' ? ' 試行' : ''}] ${r.text}`)
      if (st?.unstable) mine.push('  - 這一題你給的分數和老師的差距忽高忽低，表示容易看錯。一律先用 view 放大再給分，sure 最高填 medium')
      else if (st?.stable && !mine.length) mine.push(`  - 老師看過 ${st.seen} 份都沒改。照原本的方式改，不要因為別題的規則改變這一題的給分`)
      if (mine.length) out.push(`${q.label}：`, ...mine)
    }
    const list = (level: RuleLevel, title: string) => {
      const found = rules.filter((r) => r.level === level)
      if (found.length) out.push(title, ...found.map((r) => `  - [${r.id}${r.status === 'trial' ? ' 試行' : ''}] ${r.text}`))
    }
    list('exam', '這份考試的原則：')
    list('general', '通用原則（每份考試都用）：')
    return out.join('\n')
  }

  /** 給主控 AI 統整用：修正率、每條規則的成效、還沒變成規則的修正 */
  private learnReport(): string {
    const exam = this.exam()
    const v = this.learner.view(exam)
    const label = (id: string) => exam.answerKey.find((q) => q.id === id)?.label ?? id
    const loose = fixesOf(exam).filter((f) => !f.type && !f.reason)
    return lines(
      '各題的修正率（老師看過的考卷裡改了幾份）：',
      ...v.questions.map((q) => `- ${q.label}：看過 ${q.seen} 份，改了 ${q.changed} 份${q.changed ? `（改高 ${q.up}、改低 ${q.down}）` : ''}${q.unstable ? '，不穩：AI 看不準' : q.stable ? '，穩定' : ''}`),
      '',
      v.rules.length ? '規則和成效：' : '還沒有規則。',
      ...v.rules.map((r) => `- [${r.id}｜${STATUS_TEXT[r.status]}｜${r.where}｜${r.from === 'teacher' ? '老師' : r.from === 'ai' ? 'AI 寫的' : '自動'}] ${r.text}　用了 ${r.used} 次、老師同意 ${r.agreed}、改掉 ${r.overridden}`),
      v.observations.length > 0 && '\n觀察到、證據還不夠的：',
      ...v.observations.map((o) => `- ${o}`),
      loose.length > 0 && '\n老師改過、但分不出是哪一類錯誤、也沒寫原因的（看了例子再判斷要不要寫成題目細則）：',
      ...loose.slice(0, 20).map((f) => `- ${f.paper.id} ${label(f.s.questionId)}：AI ${f.s.was!.score} 分（${f.s.was!.deductions.map((d) => `${d.type} −${d.points}`).join('、') || '沒扣分'}）→ 老師 ${f.s.score} 分`),
      '',
      `數量上限：每一題的細則 ${LIMITS.question} 條、這份考試的原則 ${LIMITS.exam} 條、通用原則 ${LIMITS.general} 條。`
    )
  }

  private status(): string {
    const exam = this.store.exam()
    if (!exam) return '老師還沒在 App 裡選考試。'
    const { papers } = exam
    const count = (f: (p: Paper) => boolean) => papers.filter(f).length
    const fixes = this.corrections(exam).length
    return lines(
      `考試：${exam.name}，共 ${papers.length} 份考卷。`,
      `App 選了 ${this.store.settings.paneCount} 格，要開 ${this.store.settings.paneCount} 個 AI，一格一個（格子是 1 到 ${this.store.settings.paneCount}）。`,
      `答案配分：${!exam.answerKey.length ? '還沒建立，主控 AI 先執行 key' : exam.answerKeyConfirmed ? `已確認，共 ${exam.answerKey.length} 題，總分 ${exam.answerKey.reduce((a, q) => a + q.maxScore, 0)}` : '已送出，等老師確認'}`,
      `進度：待改 ${count((p) => p.status === 'pending')}、AI 改好待老師確認 ${count((p) => p.status === 'graded' && !p.confirmed)}、老師已確認 ${count((p) => p.confirmed)}、待重查 ${count((p) => !!p.recheck)}、AI 有疑問 ${count((p) => !!p.doubt)}。`,
      `正在改：${this.jobs.map((j) => `第 ${j.pane} 格 ${j.paperId}${j.paused ? '（已暫停）' : ''}`).join('、') || '沒有'}`,
      this.held && '老師按了全部暫停。',
      fixes > 0 && `老師修正過 ${fixes} 題。`,
      this.rulesText() && `老師的給分規則：\n${this.rulesText()}`
    )
  }

  // ---------- 領考卷 ----------
  private pick(): Task | null {
    const exam = this.store.exam()
    if (!exam) return null
    const skip = new Set([...this.busy(), ...(this.using ? [this.using] : [])])
    const free = exam.papers.filter((p) => !p.confirmed && !skip.has(p.id))
    const regrade = free.find((p) => p.regradeNote)
    if (regrade) return { paperId: regrade.id, task: 'regrade' }
    const fresh = free.find((p) => p.status === 'pending')
    if (fresh) return { paperId: fresh.id, task: 'grade' }
    const again = free.find((p) => p.recheck)
    return again ? { paperId: again.id, task: 'recheck' } : null
  }

  private freePane(): number {
    const n = this.store.settings.paneCount
    const find = () => Array.from({ length: n }, (_, i) => i + 1).find((p) => !this.isTaken(p)) ?? -1
    const pane = find()
    if (pane > 0) return pane
    this.expire(IDLE)
    return find()
  }

  private start(task: Task, pane: number, known: string[]): Job {
    const job: Job = { ...task, pane, stage: '正在看考卷', paused: false, before: null, notice: '', news: [], seen: Date.now(), quiet: false, upcoming: null, last: null, known }
    this.jobs.push(job)
    this.changed()
    return job
  }

  private advance(job: Job): Job {
    return this.patch(job, { ...job.upcoming!, upcoming: null, last: { paperId: job.paperId, task: job.task }, stage: '正在看考卷', paused: false, before: null })
  }

  /** AI 來領考卷。寫了格子就是原本在那一格的 AI */
  private async join(paneArg: string | undefined, isThere: IsThere, known: string[] = []): Promise<Reply> {
    const n = this.store.settings.paneCount
    let pane = paneArg ? Number(plain(paneArg).replace(/格$/, '')) : -1
    if (paneArg && (!Number.isInteger(pane) || pane < 1)) throw new Refused(`格子要寫 1 到 ${n} 的數字，例如 next 2`)
    if (pane > n) throw new Refused(`App 現在只有 ${n} 格，沒有第 ${pane} 格。回報這件事，然後停下來。`)
    const mine = this.jobs.find((j) => j.pane === pane)
    if (mine) {
      const got = await this.claim(mine.upcoming?.paperId ?? mine.paperId, '正在看考卷', isThere)
      return 'reply' in got ? got.reply : this.brief(this.patch(got.job, { known: [] }), got.job)
    }
    for (const end = Date.now() + WAIT; ; ) {
      if (!isThere()) throw new Refused('已經斷線')
      if (pane < 0) pane = this.freePane()
      if (pane > 0) this.seats[pane - 1] = Date.now()
      const exam = this.exam()
      const again = `再執行一次 next ${pane} 繼續等。`
      let wait = ''
      if (pane < 0) wait = `${n} 格都已經有 AI 了，不需要再加人。回報這件事，然後停下來。`
      else if (this.held) wait = `老師按了全部暫停。${again}`
      else if (!exam.answerKey.length) wait = `答案配分還沒建立。你是主控 AI 就先執行 key；你是子代理就${again}`
      else if (!exam.answerKeyConfirmed) wait = `老師還在 App 裡確認答案配分。${again}`
      else {
        const found = this.pick()
        if (found) return this.brief(this.start(found, pane, known), found)
        this.seats[pane - 1] = 0
        if (!this.jobs.length) this.callUser('AI 全部改完了', '打開 App 檢查成績。')
        return { text: '沒有其他考卷了。回報你這一格改了哪些考卷、建議老師抽看哪幾份和原因，然後停下來。' }
      }
      if (pane < 0 || Date.now() > end) return { text: wait }
      await sleep(400)
    }
  }

  /** 取得這一份的工作。暫停時在這裡等，老師改過就先回報，不往下執行 */
  private async claim(paperId: string, stage: string, isThere: IsThere): Promise<{ job: Job; news: string } | { reply: Reply }> {
    for (const end = Date.now() + WAIT; ; ) {
      if (!isThere()) throw new Refused('已經斷線')
      const paper = this.paper(paperId)
      let job = this.jobOn(paperId) ?? this.jobs.find((j) => j.upcoming?.paperId === paperId)
      const gone = this.jobs.find((j) => j.last?.paperId === paperId)
      if (!job && gone) throw new Refused(`${paperId} 已經交出去，開始改下一份後就不能再改。有疑問時執行 done ${paperId} "疑問"，老師會看到。`)
      if (!job?.paused && !this.held) {
        if (job?.notice) {
          const notice = job.notice
          this.patch(job, { notice: '', seen: Date.now(), quiet: false })
          return { reply: { images: [await this.shot(job.paperId, '老師改過之後的樣子', true)], text: lines(notice, '剛才的指令沒有執行。看過上面的圖和老師的修改，照同樣的標準調整後再送一次。', this.scoreLines(this.paper(job.paperId))) } }
        }
        if (paper.confirmed) throw new Refused(`${paperId} 老師已經確認，不能再改。執行 next ${job?.pane ?? ''} 拿下一份。`)
        if (!job) job = this.reopen(paperId)
        if (job.upcoming?.paperId === paperId) {
          this.finish(job.paperId, '', job.task)
          job = this.advance(job)
        }
        const news = job.news.length ? `老師剛加了規則，這一份也要照做：${job.news.join('；')}` : ''
        return { job: this.patch(job, { stage, seen: Date.now(), quiet: false, news: [] }), news }
      }
      if (Date.now() > end) return { reply: { text: '老師暫停了，剛才的指令沒有執行。再執行一次同樣的指令繼續等。', failed: true } }
      await sleep(200)
    }
  }

  /** App 重開或太久沒動靜之後，AI 回來接著改原本的考卷 */
  private reopen(paperId: string): Job {
    if (this.using === paperId) throw new Refused(`${paperId} 老師正在看。執行 next 拿下一份。`)
    const pane = this.freePane()
    if (pane < 0) throw new Refused(`${paperId} 已經不是你的考卷，現在每一格都有 AI。執行 next 拿下一份。`)
    const p = this.paper(paperId)
    return this.start({ paperId, task: p.regradeNote ? 'regrade' : p.recheck ? 'recheck' : 'grade' }, pane, [])
  }

  /** 交出一份考卷。重查和重改的標記，只有真的重查、重改過才清掉；改到一半才被標記的，留給之後重查 */
  private finish(paperId: string, doubt = '', task?: Task['task']) {
    const p = this.store.paper(paperId)
    if (!p) return
    if (task === 'recheck' || task === 'regrade') p.recheck = null
    if (task === 'regrade') p.regradeNote = ''
    if (doubt) p.doubt = doubt
    this.store.saveExam(this.exam())
  }

  // ---------- 給 AI 看的內容 ----------
  private aspect(examId: string): number {
    let a = this.aspects.get(examId)
    if (!a) {
      const { width, height } = nativeImage.createFromPath(this.store.pageFile(examId, 'student', 1)).getSize()
      a = width ? height / width : 1.414
      this.aspects.set(examId, a)
    }
    return a
  }
  /** 尺規的格子座標換成 0 到 1 */
  private toBox([l, t, r, b]: number[], examId: string): Box {
    const rows = UNITS * this.aspect(examId)
    const c = (v: number, max: number) => Math.max(0, Math.min(1, v / max))
    return [c(Math.min(l!, r!), UNITS), c(Math.min(t!, b!), rows), c(Math.max(l!, r!), UNITS), c(Math.max(t!, b!), rows)]
  }

  private async shot(paperId: string, title: string, marks: boolean, area?: Box, tag = ''): Promise<Images[number]> {
    const exam = this.exam()
    const p = this.paper(paperId)
    const max = exam.answerKey.reduce((a, q) => a + q.maxScore, 0)
    const jpeg = await this.draw({
      kind: 'page',
      examId: exam.id,
      source: 'student',
      page: p.page,
      area,
      ...(marks && { scores: p.scores, total: p.scores.length ? `${totalOf(p.scores)}/${max}` : undefined })
    })
    return { name: `${paperId}${tag}.jpg`, title, jpeg }
  }

  private corrections(exam: Exam) {
    return exam.papers
      .flatMap((p) => p.scores.filter((s) => s.by === 'teacher' && s.was).map((s) => ({ p, s, key: `${p.id}:${s.questionId}:${s.was!.at}` })))
      .sort((a, b) => b.s.was!.at - a.s.was!.at)
  }

  private keyLines(key: Question[]): string {
    return key
      .map(
        (q) =>
          `- ${q.label}（代號 ${q.id}，${q.maxScore} 分）答案：${q.answer}${q.rubric ? `；給分：${q.rubric}` : ''}；只寫答案沒有過程：${q.answerOnly !== undefined ? `給 ${q.answerOnly} 分` : '老師沒有規定，遇到時照給分標準嚴格給分、sure 填 low，並用 done 留疑問'}`
      )
      .join('\n')
  }

  private scoreLines(p: Paper): string {
    const key = this.exam().answerKey
    if (!p.scores.length) return ''
    return `目前的分數：\n${p.scores
      .map((s) => `- ${key.find((q) => q.id === s.questionId)?.label ?? s.questionId}：${s.score}/${s.maxScore}${s.by === 'teacher' ? '（老師改過，不要動）' : ''}${s.prev ? `（重查前是 ${s.prev.score} 分）` : ''}${s.comment ? `，${s.comment}` : ''}`)
      .join('\n')}`
  }

  private async brief(job: Job, task: Task): Promise<Reply> {
    const exam = this.exam()
    const p = this.paper(task.paperId)
    const label = (id: string) => exam.answerKey.find((q) => q.id === id)?.label ?? id
    const images: Images = [await this.shot(p.id, '這一份考卷', task.task !== 'grade')]
    // 老師修正過的例子：新的先給，一次不給太多
    const fresh = this.corrections(exam).filter((c) => !job.known.includes(c.key)).slice(0, CASES)
    const text: string[] = []
    for (const [i, c] of fresh.entries()) {
      const { fix, was } = c.s
      const what = fix?.type ? `AI 扣「${fix.type}」${was!.deductions.find((d) => d.type === fix.type)?.points ?? '?'} 分，老師改成扣 ${fix.points} 分` : `AI 給 ${was!.score} 分（${was!.comment || '沒寫理由'}），老師改成 ${c.s.score} 分`
      text.push(`- ${c.p.id} ${label(c.s.questionId)}：${what}${fix?.reason ? `。老師：${fix.reason}` : ''}`)
      if (i < FIXES && c.s.region) {
        const at = c.s.region
        const pad = 0.04
        const area: Box = [at[0] - pad, at[1] - pad, at[2] + pad, at[3] + pad]
        images.push({ ...(await this.shot(c.p.id, `老師修正過的例子：${c.p.id} ${label(c.s.questionId)}，AI ${was!.score} 分 → 老師 ${c.s.score} 分`, true, area, `-fix-${c.s.questionId}`)), name: `fix-${c.p.id}-${c.s.questionId}.jpg` })
      }
    }
    const keySent = job.known.includes('key')
    this.patch(job, { known: [...job.known, 'key', ...fresh.map((c) => c.key)], news: [] })
    const rules = this.rulesText()
    const only = task.task === 'recheck' && p.recheck && !p.recheck.includes('*') ? p.recheck.map(label).join('、') : ''
    return {
      images,
      text: lines(
        `考卷：${p.id}（第 ${p.page} 頁）`,
        `你的格子：第 ${job.pane} 格。只做這一格，不要替別格領考卷。`,
        task.task === 'recheck' && (only ? `這是重查：只看 ${only}。照下面最新的規則檢查這幾題，其他題不能改。有錯才用 score 改，沒問題就直接 done。` : '這是重查：老師對所有 AI 說了新的要求。照下面最新的規則檢查，有錯才用 score 改那幾題，沒問題就直接 done。'),
        task.task === 'regrade' && `這是老師要求的重改：${p.regradeNote}`,
        p.dupOf && `App 已經查過：這一份和 ${p.dupOf} 是同一張圖（重複掃描），老師會處理。照樣批改，不用為了這件事留疑問。`,
        task.task !== 'grade' && this.scoreLines(p),
        task.task === 'grade' && p.scores.some((s) => s.by === 'teacher') && this.scoreLines(p),
        keySent ? '答案配分同前（忘記了就執行 again）。' : `答案與配分：\n${this.keyLines(exam.answerKey)}`,
        rules && `老師的給分規則（方括號裡是代號，用到時寫在那一筆扣分的第 4 項；情況不同時照原本的給分標準，不要類推）：\n${rules}`,
        text.length > 0 && `老師修正過的例子（只供參考同一題、同樣的情況）：\n${text.join('\n')}`,
        '',
        task.task === 'recheck' ? `下一步：檢查後有錯就用 score ${p.id} 改那幾題，沒問題就執行 done ${p.id}。` : `下一步：讀出座號和姓名，逐題看過程給分，用 score ${p.id} 送出。`
      )
    }
  }

  // ---------- 指令 ----------
  private async zoom(paperId: string, area: number[], isThere: IsThere): Promise<Reply> {
    if (area.length !== 4 || area.some((n) => !Number.isFinite(n))) throw new Refused('要寫範圍：view 考卷 左 上 右 下，例如 view p003 2 10 18 16')
    const got = await this.claim(paperId, '正在放大看', isThere)
    if ('reply' in got) return got.reply
    const box = this.toBox(area, this.exam().id)
    return { images: [await this.shot(paperId, '放大', false, box, '-zoom')], text: got.news }
  }

  private async again(paperId: string, isThere: IsThere): Promise<Reply> {
    const got = await this.claim(paperId, '正在看考卷', isThere)
    if ('reply' in got) return got.reply
    return this.brief(this.patch(got.job, { known: [] }), got.job)
  }

  private async score(paperId: string, json: string, isThere: IsThere): Promise<Reply> {
    const got = await this.claim(paperId, '正在給分', isThere)
    if ('reply' in got) return got.reply
    const exam = this.exam()
    const p = this.paper(paperId)
    let data: any
    try {
      data = JSON.parse(json.slice(json.indexOf('{'), json.lastIndexOf('}') + 1))
    } catch {
      throw new Refused('分數不是正確的 JSON，沒有套用。格式：{"seat":"7","name":"林美華","scores":{"1":[5,"全對",[左,上,右,下]],"3":[7,[["計算",3,"5×42 算成 200"]],[左,上,右,下]]},"sure":"high","note":"評語"}')
    }
    const wrong: string[] = []
    /** 和老師的規則對不上的地方。AI 要改，或確定情況不同再用 done 完成 */
    const notices: string[] = []
    const info: string[] = []
    const { job: mine } = got
    const active = this.learner.active(exam)
    const stats = this.learner.questionStats(exam)
    const only = mine.task === 'recheck' && p.recheck && !p.recheck.includes('*') ? p.recheck : null
    const scores = data.scores ?? data['分數'] ?? {}
    for (const [name, value] of Object.entries<any>(scores)) {
      const q = exam.answerKey.find((x) => x.id === name) ?? exam.answerKey.find((x) => plain(x.id) === plain(name) || plain(x.label) === plain(name))
      if (!q) {
        wrong.push(`沒有題目「${name}」，題目代號是 ${exam.answerKey.map((x) => x.id).join('、')}`)
        continue
      }
      const [score, detail, region, codes] = Array.isArray(value) ? value : [value?.score, value?.deductions ?? value?.['扣'] ?? value?.why, value?.at ?? value?.region, value?.rules]
      const old = p.scores.find((x) => x.questionId === q.id)
      if (old?.by === 'teacher') {
        wrong.push(`${q.label} 老師改過，不能動`)
        continue
      }
      if (only && !only.includes(q.id)) {
        if (old && old.score !== score) wrong.push(`${q.label} 不在這次重查的範圍，沒有改`)
        continue
      }
      if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > q.maxScore) {
        wrong.push(`${q.label} 的分數要是 0 到 ${q.maxScore} 的數字`)
        continue
      }
      // 扣分明細：[[種類, 扣幾分, 說明, 規則代號]]。全對時寫一句話就好
      const deductions: Deduction[] = []
      let bad = ''
      if (Array.isArray(detail)) {
        for (const d of detail) {
          const [t, pts, note = '', code] = Array.isArray(d) ? d : [d?.type, d?.points, d?.note, d?.rule]
          const type = typeOf(t)
          if (!type) bad = `扣分的種類「${t}」不對，只能寫：${ERROR_TYPES.join('、')}`
          else if (typeof pts !== 'number' || !(pts > 0)) bad = `「${type}」要寫扣幾分（大於 0 的數字）`
          else if (!String(note).trim()) bad = `「${type}」要寫扣在哪裡`
          else deductions.push({ type, points: pts, note: String(note).trim(), ...(code ? { rule: String(code).toUpperCase() } : {}) })
        }
      }
      const lost = q.maxScore - score
      const sum = deductions.reduce((a, d) => a + d.points, 0)
      if (!bad && lost > 0 && !deductions.length) bad = `扣了 ${lost} 分，要寫扣在哪一類：[[種類, 扣幾分, 說明]]，種類只能寫 ${ERROR_TYPES.join('、')}`
      if (!bad && Math.abs(sum - lost) > 1e-9) bad = `扣分加起來是 ${sum} 分，但配分 ${q.maxScore} 減掉分數 ${score} 是 ${lost} 分，兩邊要一樣`
      if (bad) {
        wrong.push(`${q.label}：${bad}`)
        continue
      }
      // 規則代號：不存在的拿掉；和能用數字核對的規則對不上時提醒
      const known = (code: string) => active.find((r) => r.id === code)
      for (const d of deductions) {
        if (d.rule && !known(d.rule)) {
          info.push(`${q.label}：沒有 ${d.rule} 這條規則（或已經停用），代號已拿掉`)
          delete d.rule
        }
      }
      const questionRules = String(Array.isArray(codes) ? codes.join(' ') : (codes ?? '')).toUpperCase().match(/R\d+/g)?.filter((c) => known(c))
      const stable = stats.find((x) => x.id === q.id)?.stable
      // 同一類可能分好幾筆，核對時用這一類的總和
      const kinds = [...new Set(deductions.map((d) => d.type))]
      for (const type of kinds) {
        const same = deductions.filter((d) => d.type === type)
        const pts = same.reduce((a, d) => a + d.points, 0)
        const tag = (id: string) => same.forEach((d) => (d.rule ??= id))
        const own = active.find((r) => r.level === 'question' && r.questionId === q.id && r.type === type && r.points !== undefined)
        const wide = active.find((r) => r.level === 'exam' && r.type === type && r.ratio !== undefined) ?? active.find((r) => r.level === 'general' && r.type === type && r.ratio !== undefined)
        if (own) {
          if (Math.abs(pts - own.points!) < 1e-9) tag(own.id)
          // 只扣這一類時才核對；同時有別的錯誤時，情況可能不同
          else if (kinds.length === 1)
            notices.push(`${q.label}：老師的細則 ${own.id} 是「${type}」錯誤扣 ${own.points} 分，你扣了 ${pts} 分。情況相同就改成扣 ${own.points} 分；情況真的不同，在這筆扣分的說明寫出哪裡不同，再執行 done`)
        } else if (wide && !stable) {
          if (Math.abs(pts / q.maxScore - wide.ratio!) <= NEAR) tag(wide.id)
          else if (kinds.length === 1)
            notices.push(`${q.label}：原則 ${wide.id} 是「${type}」錯誤扣配分的約 ${Math.round(wide.ratio! * 100)}%（這一題約 ${Math.round(wide.ratio! * q.maxScore * 2) / 2} 分），你扣了 ${pts} 分。情況相同就照原則；情況真的不同，在說明寫出哪裡不同，再執行 done`)
        }
      }
      const comment = deductions.length ? deductions.map((d) => `${d.type}：${d.note}（−${d.points}）`).join('；') : typeof detail === 'string' && detail.trim() ? detail.trim() : '全對'
      const s: QuestionScore = {
        questionId: q.id,
        score,
        maxScore: q.maxScore,
        comment,
        by: 'ai',
        deductions,
        ...(questionRules?.length ? { rules: questionRules } : {}),
        ...(isNumbers(region, 4) ? { region: this.toBox(region, exam.id) } : old?.region ? { region: old.region } : {}),
        // 重查時改了分數，留下改之前的給老師看
        ...(old?.prev ? { prev: old.prev } : mine.task !== 'grade' && old && old.score !== score ? { prev: { score: old.score, at: Date.now() } } : {})
      }
      if (old) p.scores[p.scores.indexOf(old)] = s
      else p.scores.push(s)
    }
    p.scores.sort((a, b) => exam.answerKey.findIndex((x) => x.id === a.questionId) - exam.answerKey.findIndex((x) => x.id === b.questionId))
    // 重查、重改時改了分數，之前的疑問和評語就過時了
    if (mine.task !== 'grade' && p.scores.some((x) => x.by === 'ai' && x.prev && x.prev.at >= got.job.seen - 1000)) {
      p.doubt = ''
      if (p.summary && !p.summary.startsWith('（重查前）')) p.summary = `（重查前）${p.summary}`
    }
    const seat = data.seat ?? data['座號']
    const name = data.name ?? data['姓名']
    if (seat !== undefined) p.seat = String(seat)
    if (name !== undefined) p.name = String(name)
    const sure = CONF[data.sure ?? data['把握'] ?? '']
    if (sure) p.confidence = sure
    // 老師有時改高、有時改低的題目，AI 沒拿滿分時不能說很有把握
    const shaky = stats.filter((x) => x.unstable && p.scores.some((sc) => sc.questionId === x.id && sc.by === 'ai' && sc.score < sc.maxScore))
    if (shaky.length && p.confidence === 'high') {
      p.confidence = 'medium'
      info.push(`${shaky.map((x) => x.label).join('、')}容易看錯，把握程度已改成 medium`)
    }
    const note = data.note ?? data['評語']
    if (note !== undefined) p.summary = String(note)
    const left = exam.answerKey.filter((q) => !p.scores.some((s) => s.questionId === q.id))
    if (!left.length) {
      p.status = 'graded'
      p.gradedAt ??= new Date().toISOString()
    }
    p.total = totalOf(p.scores)
    this.store.saveExam(exam)

    const missing = [!p.seat && '座號', !p.name && '姓名', !p.confidence && 'sure'].filter(Boolean)
    const isReady = !wrong.length && !notices.length && !left.length && !missing.length
    const max = exam.answerKey.reduce((a, q) => a + q.maxScore, 0)
    const result = lines(
      got.news,
      wrong.length > 0 && `這些寫錯了，沒有套用：\n${wrong.join('\n')}`,
      notices.length > 0 && `注意，和老師的規則不一樣：\n${notices.join('\n')}`,
      ...info,
      left.length > 0 && `還沒給分：${left.map((q) => q.label).join('、')}`,
      missing.length > 0 && `還沒填：${missing.join('、')}`,
      `目前總分 ${p.total}/${max}。`
    )
    const image = await this.shot(paperId, '改好的樣子（紅筆）', true, undefined, '-result')
    let { job } = got
    if (isReady && !job.upcoming && !job.paused && !this.held) {
      const found = this.pick()
      if (found) job = this.patch(job, { upcoming: found })
    }
    if (!isReady || !job.upcoming) {
      this.patch(job, { stage: '正在檢查' })
      const canDone = !left.length && !missing.length
      return { images: [image], text: lines(result, `看圖確認分數和紅筆位置，要改就再執行 score（只寫要改的題）。${canDone ? `沒問題就執行 done ${paperId}` : ''}`) }
    }
    this.patch(job, { stage: '改好了，正在看下一份' })
    const next = await this.brief(job, job.upcoming)
    return {
      images: [image, ...next.images!],
      text: lines(result, `${paperId} 改好了。看圖確認，要改就再執行 score ${paperId}（只寫要改的題）；沒問題就直接改下一份，不用執行 done。`, '', '下一份', next.text)
    }
  }

  private async done(paperId: string, doubt: string, isThere: IsThere): Promise<Reply> {
    const moved = !this.jobOn(paperId) && this.jobs.find((j) => j.last?.paperId === paperId)
    if (moved) {
      if (doubt) this.finish(paperId, doubt)
      return this.brief(moved, moved)
    }
    const got = await this.claim(paperId, '完成', isThere)
    if ('reply' in got) return got.reply
    const { job } = got
    const exam = this.exam()
    const p = this.paper(paperId)
    const left = exam.answerKey.filter((q) => !p.scores.some((s) => s.questionId === q.id))
    if (left.length || !p.seat || !p.name) throw new Refused(`還不能完成。沒給分的題目：${left.map((q) => q.label).join('、') || '無'}${!p.seat || !p.name ? '；座號或姓名還沒填（看不清楚就填 "?"）' : ''}`)
    this.finish(paperId, doubt, job.task)
    if (job.upcoming) {
      const next = this.advance(job)
      return this.brief(next, next)
    }
    this.drop(paperId)
    this.seats[job.pane - 1] = Date.now()
    return this.join(String(job.pane), isThere, job.known)
  }

  private async key(arg: string): Promise<Reply> {
    const exam = this.exam()
    if (!arg.trim()) {
      const images: Images = []
      for (let i = 1; i <= Math.min(exam.answerPages, 8); i++)
        images.push({ name: `answer-${i}.jpg`, title: `解答卷第 ${i} 頁`, jpeg: await this.draw({ kind: 'page', examId: exam.id, source: 'answer', page: i }) })
      return {
        images,
        text: lines(
          exam.answerKeyConfirmed ? `老師已確認答案配分：\n${this.keyLines(exam.answerKey)}` : exam.answerKey.length ? `已送出、等老師確認的答案配分：\n${this.keyLines(exam.answerKey)}` : '還沒有答案配分。',
          !exam.answerKeyConfirmed &&
            '讀完解答卷後，用一次 key 送出每一題：key \'[{"id":"1","label":"第1題","max":5,"answer":"x=4","rubric":"移項 2 分、化簡 2 分、答案 1 分","answerOnly":1}]\'。小題分開寫（例如 2a、2b）。rubric 要寫出部分給分的標準。answerOnly 是只寫答案、沒有過程時給幾分，解答卷有寫才填，沒寫就不要填，讓老師決定。'
        )
      }
    }
    if (exam.answerKeyConfirmed) throw new Refused('老師已經確認答案配分，不能再改。要改請老師在 App 的「答案配分」修改。')
    let data: any
    try {
      data = JSON.parse(arg.slice(arg.search(/[[{]/)))
    } catch {
      throw new Refused('答案配分不是正確的 JSON，沒有套用。')
    }
    const list = Array.isArray(data) ? data : Object.entries<any>(data).map(([id, v]) => ({ id, ...v }))
    const questions: Question[] = list.map((q: any, i: number) => ({
      id: String(q.id ?? i + 1),
      label: String(q.label ?? `第${q.id ?? i + 1}題`),
      maxScore: Number(q.max ?? q.maxScore ?? 0),
      answer: String(q.answer ?? ''),
      rubric: String(q.rubric ?? ''),
      ...(Number.isFinite(Number(q.answerOnly ?? q.answer_only)) && (q.answerOnly ?? q.answer_only) !== null && (q.answerOnly ?? q.answer_only) !== '' ? { answerOnly: Number(q.answerOnly ?? q.answer_only) } : {})
    }))
    const bad = questions.filter((q) => !(q.maxScore > 0))
    if (!questions.length || bad.length) throw new Refused(`每一題都要有配分（max）。有問題的：${bad.map((q) => q.id).join('、') || '沒有題目'}`)
    if (new Set(questions.map((q) => q.id)).size !== questions.length) throw new Refused('題目代號不能重複。')
    this.store.setAnswerKey(questions, false)
    this.callUser('請確認答案配分', 'AI 整理好了答案和配分，確認後就會開始批改。')
    return { text: `已送到 App，共 ${questions.length} 題、總分 ${questions.reduce((a, q) => a + q.maxScore, 0)}。請老師在 App 的「答案配分」確認。可以先開子代理，它們會等老師確認後才開始改。` }
  }
}

/** 刪掉 AI 工作資料夾裡太舊的圖片 */
export function cleanOld(dir: string) {
  const OLD = 2 * 3600_000
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const file = `${dir}/${name}`
    if (name.endsWith('.jpg') && Date.now() - fs.statSync(file).mtimeMs > OLD) fs.rmSync(file, { force: true })
  }
}
