import type { Store } from './store'
import { ERROR_TYPES, type ErrorType, type Exam, type LearningView, type Paper, type QuestionScore, type QuestionStat, type Rule, type RuleLevel, type RuleStatus, type RuleView } from '../shared/types'

/**
 * 學習的原則：學得快，但學得窄。
 * 老師改一次並說了原因，就在「同一題、同一類錯誤」生效；要擴大到整份考試或所有考試，要有證據。
 */

/** 每一層最多幾條。超過就要合併，不能再加 */
export const LIMITS: Record<RuleLevel, number> = { question: 5, exam: 10, general: 15 }
/** 套用後老師確認了這麼多份都沒改，規則才算確立 */
const ESTABLISH = 3
/** 扣分佔配分的比例差在這以內，算一致 */
export const NEAR = 0.15
/** 老師看過這麼多份都沒改，這一題算穩定 */
const STABLE_AT = 5
const HISTORY_SHOWN = 10

export interface Fix {
  paper: Paper
  s: QuestionScore
  /** 考試:考卷:題目 */
  key: string
  type: ErrorType | null
  /** 老師認為這一類該扣幾分 */
  points: number | null
  /** AI 原本這一類扣幾分 */
  aiPoints: number | null
  reason: string
  at: number
  /** 老師把分數改高還是改低 */
  dir: 'up' | 'down'
}

export type NewRule = Omit<Rule, 'id' | 'at' | 'exceptions' | 'examId' | 'examName'>

const median = (xs: number[]) => {
  const a = [...xs].sort((x, y) => x - y)
  return a.length % 2 ? a[(a.length - 1) / 2]! : (a[a.length / 2 - 1]! + a[a.length / 2]!) / 2
}
const pct = (r: number) => `${Math.round(r * 100)}%`
export const cited = (s: { deductions: { rule?: string }[]; rules?: string[] }): string[] => [...(s.rules ?? []), ...s.deductions.flatMap((d) => (d.rule ? [d.rule] : []))]
/** 這一題這一類錯誤總共扣幾分（可能分好幾筆） */
const sumOf = (s: QuestionScore, type: ErrorType) => s.deductions.filter((d) => d.type === type).reduce((a, d) => a + d.points, 0)
const who = (p: Paper) => `${p.seat && p.seat !== '?' ? `${p.seat} 號 ` : ''}${p.name || p.id}`

/** 老師改過 AI 分數的地方 */
export function fixesOf(exam: Exam): Fix[] {
  return exam.papers.flatMap((paper) =>
    paper.scores.flatMap((s): Fix[] => {
      if (s.by !== 'teacher' || !s.was || !s.fix) return []
      const { type, points, reason } = s.fix
      return [
        {
          paper,
          s,
          key: `${exam.id}:${paper.id}:${s.questionId}`,
          type,
          points,
          aiPoints: type ? (s.was.deductions.find((d) => d.type === type)?.points ?? null) : null,
          reason,
          at: s.was.at,
          dir: s.score > s.was.score ? 'up' : 'down'
        }
      ]
    })
  )
}

export function ruleText(r: Pick<Rule, 'level' | 'type' | 'points' | 'ratio' | 'reason'>, from = ''): string {
  if (r.type && r.level === 'question' && r.points !== undefined)
    return `${r.points === 0 ? `「${r.type}」不扣分` : `「${r.type}」錯誤扣 ${r.points} 分`}${r.reason ? `。老師：${r.reason}` : ''}`
  if (r.type && r.ratio !== undefined) return `「${r.type}」錯誤扣該題配分的約 ${pct(r.ratio)}${from ? `（從${from}學到）` : ''}。有題目細則的題目照細則`
  return ''
}

export class Learner {
  constructor(private store: Store) {}

  private examsOf(rule: Rule): Exam[] {
    return rule.level === 'general' ? [...this.store.exams.values()] : [...this.store.exams.values()].filter((e) => e.id === rule.examId)
  }

  /** 規則用了幾次、老師同意幾次、改掉幾次 */
  stats(rule: Rule): Pick<RuleView, 'used' | 'agreed' | 'overridden' | 'disputes'> {
    let used = 0
    let agreed = 0
    const over: RuleView['disputes'] = []
    for (const exam of this.examsOf(rule)) {
      const label = (id: string) => exam.answerKey.find((q) => q.id === id)?.label ?? id
      for (const p of exam.papers) {
        for (const s of p.scores) {
          const key = `${exam.id}:${p.id}:${s.questionId}`
          if (s.by === 'ai' && cited(s).includes(rule.id)) {
            used++
            if (p.confirmed) agreed++
          } else if (s.by === 'teacher' && s.was && cited(s.was).includes(rule.id)) {
            used++
            over.push({ key, paperId: p.id, label: `${who(p)} ${label(s.questionId)}：AI 照這條給 ${s.was.score} 分，你改成 ${s.score} 分`, ...(s.fix && s.fix.type === rule.type && s.fix.points !== null ? { points: s.fix.points } : {}) })
          } else if (
            // 沒有引用，但老師在同一題、同一類錯誤給了不一樣的扣分
            s.by === 'teacher' && s.was && s.fix && rule.level === 'question' && rule.type && rule.points !== undefined &&
            exam.id === rule.examId && s.questionId === rule.questionId && s.fix.type === rule.type &&
            s.fix.points !== null && s.fix.points !== rule.points && s.was.at >= rule.at
          ) {
            over.push({ key, paperId: p.id, label: `${who(p)} ${label(s.questionId)}：規則是扣 ${rule.points} 分，你這一份改成扣 ${s.fix.points} 分`, points: s.fix.points })
          }
        }
      }
    }
    return { used, agreed, overridden: over.length, disputes: over.filter((d) => !rule.exceptions.includes(d.key)) }
  }

  private statusOf(rule: Rule, st = this.stats(rule)): RuleStatus {
    if (rule.suggested) return 'suggested'
    if (st.disputes.length) return 'disputed'
    return rule.forced || st.agreed >= ESTABLISH ? 'established' : 'trial'
  }

  toView(rule: Rule, exam: Exam | null): RuleView {
    const st = this.stats(rule)
    const where = rule.level === 'general' ? '所有考試' : rule.level === 'exam' ? '這份考試' : (exam?.answerKey.find((q) => q.id === rule.questionId)?.label ?? `第${rule.questionId}題`)
    return { ...rule, ...st, status: this.statusOf(rule, st), where }
  }

  /** 要交給 AI 的規則：試行和確立的 */
  active(exam: Exam): RuleView[] {
    return this.store
      .rulesFor(exam.id)
      .map((r) => this.toView(r, exam))
      .filter((r) => r.status === 'trial' || r.status === 'established')
  }

  questionStats(exam: Exam): QuestionStat[] {
    const fixes = fixesOf(exam)
    return exam.answerKey.map((q) => {
      const seen = exam.papers.filter((p) => (p.confirmed || p.scores.some((s) => s.by === 'teacher')) && p.scores.some((s) => s.questionId === q.id)).length
      const mine = fixes.filter((f) => f.s.questionId === q.id)
      const up = mine.filter((f) => f.dir === 'up').length
      const down = mine.length - up
      return {
        id: q.id,
        label: q.label,
        seen,
        changed: mine.length,
        up,
        down,
        // 兩邊都有，而且沒有哪一邊多到三倍以上
        unstable: up > 0 && down > 0 && Math.min(up, down) * 3 >= Math.max(up, down),
        stable: seen >= STABLE_AT && mine.length === 0
      }
    })
  }

  private count(exam: Exam, level: RuleLevel, questionId?: string): number {
    return this.store.rulesFor(exam.id).filter((r) => r.level === level && !r.suggested && (level !== 'question' || r.questionId === questionId)).length
  }

  /** 從老師的修正看出可以新增哪些規則，以及還不夠證據的觀察 */
  analyze(exam: Exam): { candidates: NewRule[]; observations: string[] } {
    const candidates: NewRule[] = []
    const observations: string[] = []
    const rules = this.store.rulesFor(exam.id)
    const { dismissed } = this.store
    const label = (id: string) => exam.answerKey.find((q) => q.id === id)?.label ?? id
    const max = (id: string) => exam.answerKey.find((q) => q.id === id)?.maxScore ?? 0

    // 題目細則：同一題、同一類錯誤
    const groups = new Map<string, Fix[]>()
    for (const f of fixesOf(exam)) {
      if (!f.type || f.points === null) continue
      const k = `${f.s.questionId}|${f.type}`
      groups.set(k, [...(groups.get(k) ?? []), f])
    }
    for (const [k, g] of groups) {
      const [qid, type] = k.split('|') as [string, ErrorType]
      const key = `q:${exam.id}:${qid}:${type}`
      if (rules.some((r) => r.key === key)) continue
      if ((dismissed[key] ?? 0) >= Math.max(...g.map((f) => f.at))) continue
      const name = `${label(qid)}「${type}」`
      const reasoned = g.filter((f) => f.reason).sort((a, b) => b.at - a.at)
      let points: number
      if (reasoned.length) points = reasoned[0]!.points!
      else {
        const ups = g.filter((f) => f.dir === 'up').length
        if (ups && ups < g.length) {
          observations.push(`${name}：你有時改高、有時改低（改高 ${ups} 次、改低 ${g.length - ups} 次）。這是 AI 看不準，所以不產生規則`)
          continue
        }
        const tally = new Map<number, number>()
        for (const f of g) tally.set(f.points!, (tally.get(f.points!) ?? 0) + 1)
        const same = [...tally].find(([, n]) => n >= 2)
        if (!same) {
          observations.push(
            g.length === 1
              ? `${name}：AI 扣 ${g[0]!.aiPoints} 分，你改成扣 ${g[0]!.points} 分（1 次）。再出現一次同樣的修正，或寫上原因，就會開始試行`
              : `${name}：你改了 ${g.length} 次，但每次扣的分數不一樣（${g.map((f) => f.points).join('、')} 分）。寫上原因才會變成規則`
          )
          continue
        }
        points = same[0]
      }
      if (this.count(exam, 'question', qid) >= LIMITS.question) {
        observations.push(`${name}：${label(qid)} 已經有 ${LIMITS.question} 條細則，要先合併或刪掉才能再加`)
        continue
      }
      const reason = reasoned[0]?.reason
      candidates.push({ level: 'question', questionId: qid, type, points, reason, from: reasoned.length ? 'teacher' : 'auto', key, text: ruleText({ level: 'question', type, points, reason }) })
    }

    // 這份考試的原則：同一類錯誤在兩個以上的題目都有細則，而且比例一致
    const views = this.active(exam)
    for (const type of ERROR_TYPES) {
      const key = `e:${exam.id}:${type}`
      if (rules.some((r) => r.key === key || (r.level !== 'question' && r.type === type))) continue
      const qr = views.filter((r) => r.level === 'question' && r.type === type && r.points !== undefined && r.from !== 'ai' && max(r.questionId!) > 0)
      const qs = new Set(qr.map((r) => r.questionId!))
      if (qs.size < 2) continue
      if ((dismissed[key] ?? 0) >= Math.max(...qr.map((r) => r.at))) continue
      const ratios = qr.map((r) => r.points! / max(r.questionId!))
      const from = [...qs].map(label).join('、')
      if (Math.max(...ratios) - Math.min(...ratios) > NEAR) {
        observations.push(`「${type}」：${from}扣的比例差太多（${ratios.map(pct).join('、')}），沒有整理成整份考試的原則`)
        continue
      }
      const ratio = median(ratios)
      // 用老師確認過、沒改的扣分核對。對不上就表示這條太寬
      const against: string[] = []
      for (const p of exam.papers) {
        if (!p.confirmed) continue
        for (const s of p.scores) {
          if (s.by !== 'ai' || qs.has(s.questionId)) continue
          const pts = sumOf(s, type)
          if (pts > 0 && Math.abs(pts / s.maxScore - ratio) > NEAR) against.push(`${who(p)} ${label(s.questionId)}`)
        }
      }
      if (against.length) {
        observations.push(`「${type}」沒有升成整份考試的原則：你確認過的 ${against.slice(0, 3).join('、')}${against.length > 3 ? ` 等 ${against.length} 處` : ''}扣的比例和它不一致（它是約 ${pct(ratio)}）`)
        continue
      }
      if (this.count(exam, 'exam') >= LIMITS.exam) {
        observations.push(`「${type}」：這份考試已經有 ${LIMITS.exam} 條原則，要先合併或刪掉才能再加`)
        continue
      }
      candidates.push({ level: 'exam', type, ratio, from: 'auto', key, text: ruleText({ level: 'exam', type, ratio }, from) })
    }

    // 通用原則：兩份考試都確立了同一類的原則，才建議，而且要老師同意
    for (const r of views) {
      if (r.level !== 'exam' || !r.type || r.ratio === undefined || r.status !== 'established') continue
      const key = `g:${r.type}`
      if (this.store.rules.some((o) => o.key === key || (o.level === 'general' && o.type === r.type)) || dismissed[key]) continue
      const others = this.store.rules.filter(
        (o) => o.level === 'exam' && o.examId !== exam.id && o.type === r.type && o.ratio !== undefined && Math.abs(o.ratio - r.ratio!) <= NEAR && this.statusOf(o) === 'established'
      )
      if (!others.length) continue
      const ratio = median([r.ratio, ...others.map((o) => o.ratio!)])
      candidates.push({ level: 'general', type: r.type, ratio, from: 'auto', key, suggested: true, text: ruleText({ level: 'general', type: r.type, ratio }, `「${r.examName}」「${others[0]!.examName}」`) })
    }
    return { candidates, observations }
  }

  /** 把證據足夠的規則建立起來。回傳新建立的 */
  derive(exam: Exam): Rule[] {
    const made: Rule[] = []
    // 題目細則建立後，可能接著湊成整份考試的原則
    for (let round = 0; round < 3; round++) {
      const { candidates } = this.analyze(exam)
      if (!candidates.length) break
      for (const c of candidates) made.push(this.store.addRule(c, `新增${c.level === 'question' ? '題目細則' : c.level === 'exam' ? '考試原則' : '通用原則的建議'}`))
    }
    return made
  }

  /** 新規則出現後，哪些考卷的哪幾題要重查。只查對得上的 */
  targets(rule: Rule, exam: Exam, except: string, dir?: 'up' | 'down'): [Paper, string[]][] {
    const out: [Paper, string[]][] = []
    if (rule.suggested) return out
    const stable = new Set(this.questionStats(exam).filter((q) => q.stable).map((q) => q.id))
    const own = new Set(this.store.rulesFor(exam.id).filter((r) => r.level === 'question' && r.type === rule.type && r.id !== rule.id).map((r) => r.questionId))
    for (const p of exam.papers) {
      if (p.id === except || p.confirmed || p.status !== 'graded') continue
      const ai = p.scores.filter((s) => s.by === 'ai')
      let qs: string[]
      if (rule.level === 'question') {
        const s = ai.find((x) => x.questionId === rule.questionId)
        const hit = !s ? false : rule.type && rule.points !== undefined ? sumOf(s, rule.type) > 0 && sumOf(s, rule.type) !== rule.points : dir === 'down' || s.score < s.maxScore
        qs = hit ? [rule.questionId!] : []
      } else if (rule.type && rule.ratio !== undefined) {
        qs = ai
          .filter((s) => !own.has(s.questionId) && !stable.has(s.questionId) && sumOf(s, rule.type!) > 0 && Math.abs(sumOf(s, rule.type!) / s.maxScore - rule.ratio!) > NEAR)
          .map((s) => s.questionId)
      } else qs = ai.length ? ['*'] : []
      if (qs.length) out.push([p, qs])
    }
    return out
  }

  view(exam: Exam | null): LearningView {
    const order: Record<RuleStatus, number> = { disputed: 0, suggested: 1, trial: 2, established: 3 }
    const level: Record<RuleLevel, number> = { question: 0, exam: 1, general: 2 }
    const rules = this.store
      .rulesFor(exam?.id)
      .map((r) => this.toView(r, exam))
      .sort((a, b) => order[a.status] - order[b.status] || level[a.level] - level[b.level] || (a.questionId ?? '').localeCompare(b.questionId ?? '', undefined, { numeric: true }) || a.at - b.at)
    const questions = exam ? this.questionStats(exam) : []
    const observations = exam ? this.analyze(exam).observations : []
    for (const q of questions) {
      if (q.unstable) observations.unshift(`${q.label}：你改高 ${q.up} 次、改低 ${q.down} 次，AI 這一題看不準。已經要求 AI 這一題先放大再給分，這些考卷也會排在前面讓你檢查`)
    }
    return {
      rules,
      questions,
      observations,
      history: this.store.history.map(({ at, label }) => ({ at, label })).reverse().slice(0, HISTORY_SHOWN),
      waiting: rules.filter((r) => r.status === 'disputed' || r.status === 'suggested').length,
      limits: LIMITS
    }
  }
}
