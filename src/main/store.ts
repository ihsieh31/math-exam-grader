import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { ErrorType, Exam, ExamSummary, PaneCount, Paper, Question, QuestionScore, Rule, Settings } from '../shared/types'

const now = () => new Date().toISOString()

function writeJson(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2))
  fs.renameSync(tmp, file)
}

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T
  } catch {
    return fallback
  }
}

export const totalOf = (scores: QuestionScore[]) => scores.reduce((a, s) => a + s.score, 0)

interface RuleFile {
  next: number
  rules: Rule[]
  /** 老師刪掉的自動規則：key → 刪除時間。之後有新的修正才會再出現 */
  dismissed: Record<string, number>
  /** 每次變動前的樣子，可以還原 */
  history: { at: number; label: string; rules: Rule[] }[]
}
const HISTORY = 30

/** 老師這次修正改的是哪一類錯誤、那一類該扣幾分。AI 只扣了一類時才分得出來 */
function fixOf(s: QuestionScore): QuestionScore['fix'] {
  if (!s.was) return undefined
  const reason = s.fix?.reason ?? ''
  const d = s.was.deductions
  // 只扣了一類（可能分好幾筆）時，老師的改動就算在這一類
  if (d.length && d.every((x) => x.type === d[0]!.type)) return { type: d[0]!.type, points: s.maxScore - s.score, reason }
  // 老師指定過是哪一類時保留
  const type = s.fix?.type && d.some((x) => x.type === s.fix!.type) ? s.fix.type : null
  return { type, points: type ? pointsFor(s, type) : null, reason }
}

/** 好幾筆扣分裡，老師的改動算在 type 這一類時，那一類該扣幾分 */
function pointsFor(s: QuestionScore, type: ErrorType): number | null {
  const same = s.was?.deductions.filter((x) => x.type === type) ?? []
  if (!same.length || !s.was) return null
  const points = same.reduce((a, x) => a + x.points, 0) + (s.was.score - s.score)
  return points >= 0 ? points : null
}

/** 考試、考卷、規則的存檔。每份考試一個 exam.json，圖片放在 pages/ */
export class Store extends EventEmitter {
  readonly dataDir: string
  settings: Settings
  exams = new Map<string, Exam>()
  private ruleFile: RuleFile
  private timer: NodeJS.Timeout | null = null

  constructor(dataDir: string) {
    super()
    this.setMaxListeners(100)
    this.dataDir = dataDir
    fs.mkdirSync(path.join(dataDir, 'exams'), { recursive: true })
    this.settings = { paneCount: 4, activeExamId: null, ...readJson<Partial<Settings>>(this.file('settings.json'), {}) }
    const saved = readJson<Partial<RuleFile> | null>(this.file('rules.json'), null)
    this.ruleFile = { next: 1, rules: [], dismissed: {}, history: [], ...(saved && !Array.isArray(saved) ? saved : {}) }
    for (const dir of fs.readdirSync(path.join(dataDir, 'exams'))) {
      const exam = readJson<Exam | null>(path.join(dataDir, 'exams', dir, 'exam.json'), null)
      if (!exam || !(exam.studentPages > 0)) continue
      for (const p of exam.papers) for (const sc of p.scores) sc.deductions ??= []
      this.exams.set(exam.id, exam)
      if (exam.papers.some((p) => p.dupOf === undefined)) this.findDuplicates(exam)
    }
    if (this.settings.activeExamId && !this.exams.has(this.settings.activeExamId)) this.settings.activeExamId = null
  }

  private file(name: string) {
    return path.join(this.dataDir, name)
  }
  examDir(id: string) {
    return path.join(this.dataDir, 'exams', id)
  }
  pageFile(examId: string, kind: 'student' | 'answer', page: number) {
    return path.join(this.examDir(examId), 'pages', `${kind}-${String(page).padStart(3, '0')}.jpg`)
  }

  changed() {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      this.emit('changed')
    }, 50)
  }
  saveSettings() {
    writeJson(this.file('settings.json'), this.settings)
    this.changed()
  }
  saveExam(exam: Exam) {
    writeJson(path.join(this.examDir(exam.id), 'exam.json'), exam)
    this.changed()
  }
  saveRules() {
    writeJson(this.file('rules.json'), this.ruleFile)
    this.changed()
  }
  get rules(): Rule[] {
    return this.ruleFile.rules
  }
  get dismissed() {
    return this.ruleFile.dismissed
  }
  get history() {
    return this.ruleFile.history
  }

  summaries(): ExamSummary[] {
    return [...this.exams.values()]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((e) => ({
        id: e.id,
        name: e.name,
        createdAt: e.createdAt,
        total: e.papers.length,
        graded: e.papers.filter((p) => p.status === 'graded').length,
        confirmed: e.papers.filter((p) => p.confirmed).length
      }))
  }

  exam(): Exam | null {
    return this.settings.activeExamId ? (this.exams.get(this.settings.activeExamId) ?? null) : null
  }

  paper(id: string): Paper | undefined {
    return this.exam()?.papers.find((p) => p.id === id)
  }

  setPaneCount(n: PaneCount) {
    this.settings.paneCount = n
    this.saveSettings()
  }

  setActiveExam(id: string | null) {
    this.settings.activeExamId = id
    this.saveSettings()
  }

  // ---------- 考試 ----------
  createExam(name: string, studentPdfName: string, answerPdfName: string): string {
    const id = `${new Date().toISOString().slice(0, 10)}-${randomUUID().slice(0, 6)}`
    this.exams.set(id, {
      id,
      name,
      createdAt: now(),
      studentPdfName,
      answerPdfName,
      studentPages: 0,
      answerPages: 0,
      answerKey: [],
      answerKeyConfirmed: false,
      papers: []
    })
    fs.mkdirSync(path.join(this.examDir(id), 'pages'), { recursive: true })
    return id
  }

  savePageImage(examId: string, kind: 'student' | 'answer', page: number, data: Buffer) {
    fs.writeFileSync(this.pageFile(examId, kind, page), data)
  }

  /** 圖片一模一樣的考卷（重複掃描），記下是哪一份的重複 */
  findDuplicates(exam: Exam): number {
    const seen = new Map<string, string>()
    let n = 0
    for (const p of exam.papers) {
      const file = this.pageFile(exam.id, 'student', p.page)
      const hash = fs.existsSync(file) ? createHash('sha1').update(fs.readFileSync(file)).digest('hex') : ''
      p.dupOf = (hash && seen.get(hash)) || null
      if (p.dupOf) n++
      else if (hash) seen.set(hash, p.id)
    }
    this.saveExam(exam)
    return n
  }

  finalizeExam(examId: string, studentPages: number, answerPages: number): number {
    const exam = this.exams.get(examId)
    if (!exam) throw new Error('找不到考試')
    exam.studentPages = studentPages
    exam.answerPages = answerPages
    exam.papers = Array.from({ length: studentPages }, (_, i) => ({
      id: `p${String(i + 1).padStart(3, '0')}`,
      page: i + 1,
      status: 'pending',
      seat: '',
      name: '',
      scores: [],
      total: null,
      confidence: null,
      summary: '',
      doubt: '',
      confirmed: false,
      recheck: null,
      regradeNote: '',
      gradedAt: null
    }))
    const dups = this.findDuplicates(exam)
    this.setActiveExam(examId)
    return dups
  }

  /** 匯入失敗時清掉做到一半的考試 */
  dropExam(examId: string) {
    this.exams.delete(examId)
    fs.rmSync(this.examDir(examId), { recursive: true, force: true })
    this.ruleFile.rules = this.rules.filter((r) => r.level === 'general' || r.examId !== examId)
    this.saveRules()
    if (this.settings.activeExamId === examId) this.setActiveExam(null)
  }

  renameExam(examId: string, name: string) {
    const exam = this.exams.get(examId)
    if (!exam) return
    exam.name = name
    this.saveExam(exam)
  }

  setAnswerKey(questions: Question[], confirmed: boolean) {
    const exam = this.exam()
    if (!exam) throw new Error('沒有選定的考試')
    exam.answerKey = questions
    exam.answerKeyConfirmed = confirmed
    const max = new Map(questions.map((q) => [q.id, q.maxScore]))
    for (const p of exam.papers) {
      p.scores = p.scores.filter((s) => max.has(s.questionId)).map((s) => ({ ...s, maxScore: max.get(s.questionId)! }))
      if (p.status === 'graded') p.total = totalOf(p.scores)
    }
    this.saveExam(exam)
  }

  // ---------- 老師改考卷 ----------
  /** 老師改分數。AI 原本的分數和扣分記在 was，之後當作例子 */
  teacherScore(paperId: string, questionId: string, score: number) {
    const exam = this.exam()!
    const paper = this.paper(paperId)
    const q = exam.answerKey.find((x) => x.id === questionId)
    if (!paper || !q) return
    const s = Math.max(0, Math.min(q.maxScore, score))
    const old = paper.scores.find((x) => x.questionId === questionId)
    if (old) {
      if (old.score === s) return
      if (old.by === 'ai') old.was = { score: old.score, comment: old.comment, deductions: old.deductions, rules: old.rules, at: Date.now() }
      Object.assign(old, { score: s, by: 'teacher', deductions: [], rules: undefined, prev: undefined })
      // 改回 AI 原本的分數就當作沒改過
      if (old.was && old.was.score === s) {
        Object.assign(old, { by: 'ai', comment: old.was.comment, deductions: old.was.deductions, rules: old.was.rules, was: undefined, fix: undefined })
      } else {
        old.fix = fixOf(old)
        old.comment = old.fix?.reason || (old.was ? `老師改成 ${s} 分` : '')
      }
    } else paper.scores.push({ questionId, score: s, maxScore: q.maxScore, comment: '', by: 'teacher', deductions: [] })
    paper.scores.sort((a, b) => exam.answerKey.findIndex((x) => x.id === a.questionId) - exam.answerKey.findIndex((x) => x.id === b.questionId))
    if (paper.scores.length === exam.answerKey.length) paper.status = 'graded'
    paper.total = totalOf(paper.scores)
    this.saveExam(exam)
  }

  /** AI 扣了好幾類時，老師指出改的是哪一類 */
  attribute(paperId: string, questionId: string, type: ErrorType): boolean {
    const s = this.paper(paperId)?.scores.find((x) => x.questionId === questionId)
    if (!s?.was || !s.fix) return false
    const points = pointsFor(s, type)
    if (points === null) return false
    s.fix = { ...s.fix, type, points }
    this.saveExam(this.exam()!)
    return true
  }

  /** 老師說為什麼這樣改 */
  explain(paperId: string, questionIds: string[], reason: string): QuestionScore[] {
    const paper = this.paper(paperId)
    const done: QuestionScore[] = []
    for (const s of paper?.scores ?? []) {
      if (!questionIds.includes(s.questionId) || s.by !== 'teacher' || !s.fix) continue
      s.fix.reason = reason
      s.comment = reason
      done.push(s)
    }
    if (done.length) this.saveExam(this.exam()!)
    return done
  }

  teacherInfo(paperId: string, patch: { seat?: string; name?: string }) {
    const paper = this.paper(paperId)
    if (!paper) return
    Object.assign(paper, patch)
    this.saveExam(this.exam()!)
  }

  confirm(paperId: string, confirmed: boolean) {
    const paper = this.paper(paperId)
    if (!paper) return
    paper.confirmed = confirmed
    if (confirmed) paper.recheck = null
    this.saveExam(this.exam()!)
  }

  regrade(paperId: string, note: string) {
    const paper = this.paper(paperId)
    if (!paper) return
    paper.regradeNote = note || '老師要求重改'
    paper.confirmed = false
    this.saveExam(this.exam()!)
  }

  // ---------- 規則 ----------
  /** 用得到的規則：這份考試的題目細則、原則，加上通用原則 */
  rulesFor(examId: string | undefined) {
    return this.rules.filter((r) => r.level === 'general' || r.examId === examId)
  }

  /** 規則變動前先記下來，之後可以還原 */
  snapshot(label: string) {
    // 時間當作代號，同一毫秒內的變動也要分得開
    const at = Math.max(Date.now(), (this.history.at(-1)?.at ?? 0) + 1)
    this.history.push({ at, label, rules: structuredClone(this.rules) })
    if (this.history.length > HISTORY) this.history.splice(0, this.history.length - HISTORY)
  }

  addRule(input: Omit<Rule, 'id' | 'at' | 'exceptions' | 'examId' | 'examName'>, label: string): Rule {
    const exam = this.exam()
    this.snapshot(label)
    const rule: Rule = { ...input, id: `R${this.ruleFile.next++}`, examId: exam?.id ?? '', examName: exam?.name ?? '', exceptions: [], at: Date.now() }
    this.rules.push(rule)
    this.saveRules()
    return rule
  }

  updateRule(id: string, patch: Partial<Rule>, label: string) {
    const r = this.rules.find((x) => x.id === id)
    if (!r) return
    this.snapshot(label)
    Object.assign(r, patch)
    this.saveRules()
  }

  removeRule(id: string, label: string) {
    const r = this.rules.find((x) => x.id === id)
    if (!r) return
    this.snapshot(label)
    // 自動產生的規則刪掉後，有新的修正才會再出現
    if (r.key) this.dismissed[r.key] = Date.now()
    this.ruleFile.rules = this.rules.filter((x) => x.id !== id)
    this.saveRules()
  }

  /** 回到某一次變動之前 */
  restore(at: number): boolean {
    const i = this.history.findIndex((h) => h.at === at)
    if (i < 0) return false
    const { rules } = this.history[i]!
    this.history.splice(i)
    this.ruleFile.rules = rules
    for (const r of rules) if (r.key) delete this.dismissed[r.key]
    this.saveRules()
    return true
  }
}
