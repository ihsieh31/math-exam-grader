import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Store, totalOf } from '../src/main/store'
import { Learner, LIMITS } from '../src/main/learn'
import type { Deduction, ErrorType, Exam } from '../src/shared/types'

let dir: string
let store: Store
let learner: Learner
let exam: Exam

/** 三題：第1題 5 分、第2題 5 分、第3題 10 分；12 份考卷 */
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grader-'))
  store = new Store(dir)
  learner = new Learner(store)
  const id = store.createExam('測試', 's.pdf', 'a.pdf')
  store.finalizeExam(id, 12, 1)
  store.setAnswerKey(
    [
      { id: '1', label: '第1題', maxScore: 5, answer: '', rubric: '' },
      { id: '2', label: '第2題', maxScore: 5, answer: '', rubric: '' },
      { id: '3', label: '第3題', maxScore: 10, answer: '', rubric: '' }
    ],
    true
  )
  exam = store.exam()!
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const paper = (n: number) => exam.papers[n - 1]!
const d = (type: ErrorType, points: number, rule?: string): Deduction => ({ type, points, note: '說明', ...(rule ? { rule } : {}) })

/** AI 給分 */
function ai(n: number, q: string, deductions: Deduction[] = []) {
  const p = paper(n)
  const max = exam.answerKey.find((x) => x.id === q)!.maxScore
  p.scores = p.scores.filter((s) => s.questionId !== q)
  p.scores.push({ questionId: q, score: max - deductions.reduce((a, x) => a + x.points, 0), maxScore: max, comment: '', by: 'ai', deductions })
  p.status = 'graded'
  p.total = totalOf(p.scores)
}
/** 老師把某一題改成 score 分，可以附原因 */
function teacher(n: number, q: string, score: number, reason = '') {
  store.teacherScore(paper(n).id, q, score)
  if (reason) store.explain(paper(n).id, [q], reason)
  return learner.derive(exam)
}
const rules = () => learner.view(exam).rules

describe('題目細則：學得快，但學得窄', () => {
  it('改一次、沒寫原因：只是觀察，不產生規則', () => {
    ai(1, '3', [d('計算', 6)])
    expect(teacher(1, '3', 7)).toEqual([])
    expect(learner.view(exam).observations.join()).toContain('再出現一次')
  })

  it('改一次並寫了原因：立刻在同一題、同一類錯誤試行', () => {
    ai(1, '3', [d('計算', 6)])
    const made = teacher(1, '3', 7, '公式和代入都對，只扣計算分')
    expect(made).toHaveLength(1)
    expect(made[0]).toMatchObject({ level: 'question', questionId: '3', type: '計算', points: 3, from: 'teacher' })
    expect(rules()[0]).toMatchObject({ status: 'trial', where: '第3題' })
    expect(rules()[0]!.text).toContain('扣 3 分')
  })

  it('沒寫原因，但同樣的修正出現兩次：開始試行', () => {
    ai(1, '3', [d('計算', 6)])
    ai(2, '3', [d('計算', 5)])
    expect(teacher(1, '3', 7)).toHaveLength(0)
    const made = teacher(2, '3', 7)
    expect(made).toHaveLength(1)
    expect(made[0]).toMatchObject({ points: 3, from: 'auto' })
  })

  it('兩次扣的分數不一樣：不產生規則', () => {
    ai(1, '3', [d('計算', 6)])
    ai(2, '3', [d('計算', 6)])
    teacher(1, '3', 7)
    expect(teacher(2, '3', 8)).toHaveLength(0)
    expect(learner.view(exam).observations.join()).toContain('每次扣的分數不一樣')
  })

  it('AI 扣了好幾類：分不出來就不產生能核對的規則，老師指定之後才算', () => {
    ai(1, '3', [d('代入', 2), d('計算', 4)])
    expect(teacher(1, '3', 6, '計算只扣 2 分')).toHaveLength(0)
    expect(store.attribute(paper(1).id, '3', '計算')).toBe(true)
    const made = learner.derive(exam)
    expect(made[0]).toMatchObject({ type: '計算', points: 2 })
  })

  it('改回 AI 原本的分數：當作沒改過', () => {
    ai(1, '3', [d('計算', 6)])
    teacher(1, '3', 7)
    store.teacherScore(paper(1).id, '3', 4)
    const s = paper(1).scores.find((x) => x.questionId === '3')!
    expect(s.by).toBe('ai')
    expect(s.was).toBeUndefined()
    expect(s.deductions).toHaveLength(1)
  })
})

describe('偏了還是不穩', () => {
  it('有時改高、有時改低：不產生規則，標成不穩', () => {
    ai(1, '2', [d('計算', 3)])
    ai(2, '2', [d('計算', 1)])
    teacher(1, '2', 4)
    expect(teacher(2, '2', 2)).toHaveLength(0)
    expect(learner.questionStats(exam).find((q) => q.id === '2')).toMatchObject({ up: 1, down: 1, unstable: true })
    expect(learner.view(exam).observations.join()).toContain('看不準')
  })

  it('老師看過五份都沒改：穩定', () => {
    for (let n = 1; n <= 5; n++) {
      ai(n, '1')
      store.confirm(paper(n).id, true)
    }
    expect(learner.questionStats(exam).find((q) => q.id === '1')).toMatchObject({ seen: 5, changed: 0, stable: true })
  })
})

describe('重查只查對得上的', () => {
  it('同一題、同一類、扣分不一樣的才重查', () => {
    ai(1, '3', [d('計算', 6)])
    ai(2, '3', [d('計算', 6)]) // 要重查
    ai(3, '3', [d('計算', 3)]) // 已經一樣
    ai(4, '3', [d('公式', 4)]) // 不同類
    ai(5, '3') // 全對
    ai(6, '3', [d('計算', 6)])
    store.confirm(paper(6).id, true) // 老師確認過，不動
    ai(7, '2', [d('計算', 2)]) // 別題
    const [rule] = teacher(1, '3', 7, '只扣計算分')
    const hits = learner.targets(rule!, exam, paper(1).id)
    expect(hits.map(([p, qs]) => [p.id, qs])).toEqual([[paper(2).id, ['3']]])
  })
})

describe('規則靠證據升降', () => {
  const setup = () => {
    ai(1, '3', [d('計算', 6)])
    return teacher(1, '3', 7, '只扣計算分')[0]!
  }

  it('套用後老師確認三份沒改：確立', () => {
    const r = setup()
    for (const n of [2, 3]) {
      ai(n, '3', [d('計算', 3, r.id)])
      store.confirm(paper(n).id, true)
    }
    expect(rules()[0]).toMatchObject({ status: 'trial', used: 2, agreed: 2 })
    ai(4, '3', [d('計算', 3, r.id)])
    store.confirm(paper(4).id, true)
    expect(rules()[0]).toMatchObject({ status: 'established', agreed: 3 })
  })

  it('套用後被老師改掉：停用，等老師決定；說是例外就恢復', () => {
    const r = setup()
    ai(2, '3', [d('計算', 3, r.id)])
    teacher(2, '3', 9)
    const v = rules()[0]!
    expect(v.status).toBe('disputed')
    expect(v.disputes).toHaveLength(1)
    expect(learner.active(exam)).toHaveLength(0)
    store.updateRule(r.id, { exceptions: v.disputes.map((x) => x.key) }, '例外')
    expect(rules()[0]!.status).toBe('trial')
  })

  it('沒有引用規則，但老師在同一題同一類給了不一樣的扣分：也算被改掉', () => {
    setup()
    ai(2, '3', [d('計算', 6)])
    teacher(2, '3', 9, '這份只扣 1 分')
    expect(rules()[0]!.status).toBe('disputed')
  })
})

describe('整份考試的原則：要兩題都成立，而且和確認過的考卷對得上', () => {
  const two = () => {
    ai(1, '3', [d('計算', 6)])
    teacher(1, '3', 7, '只扣計算分') // 3/10 = 30%
    ai(2, '2', [d('計算', 3)])
    return teacher(2, '2', 3, '只扣計算分') // 2/5 = 40%
  }

  it('兩題比例一致：自動進試行', () => {
    const made = two()
    expect(made.map((r) => r.level)).toEqual(['question', 'exam'])
    expect(made[1]).toMatchObject({ type: '計算', from: 'auto' })
    expect(made[1]!.ratio).toBeCloseTo(0.35)
  })

  it('老師確認過的考卷扣的比例不一樣：不升級，並說明是哪一份', () => {
    ai(9, '1', [d('計算', 4)]) // 第1題扣 80%，老師確認過
    store.confirm(paper(9).id, true)
    const made = two()
    expect(made.map((r) => r.level)).toEqual(['question'])
    expect(learner.view(exam).observations.join()).toContain('沒有升成整份考試的原則')
  })

  it('兩題扣的比例差太多：不升級', () => {
    ai(1, '3', [d('計算', 6)])
    teacher(1, '3', 9, '只扣 1 分') // 10%
    ai(2, '2', [d('計算', 1)])
    const made = teacher(2, '2', 2, '扣 3 分') // 60%
    expect(made.map((r) => r.level)).toEqual(['question'])
  })

  it('考試原則的重查：跳過有自己細則的題目和穩定的題目', () => {
    for (let n = 3; n <= 7; n++) {
      ai(n, '1')
      store.confirm(paper(n).id, true)
    }
    ai(8, '1', [d('計算', 4)]) // 第1題穩定，不重查
    ai(8, '3', [d('計算', 6)]) // 第3題有自己的細則，由細則去查
    const made = two()
    const principle = made.find((r) => r.level === 'exam')!
    expect(learner.targets(principle, exam, '')).toEqual([])
  })
})

describe('數量上限、刪除、還原', () => {
  it('一題最多五條細則', () => {
    const types: ErrorType[] = ['觀念', '公式', '代入', '計算', '沒過程', '沒化簡']
    types.forEach((t, i) => {
      ai(i + 1, '3', [d(t, 6)])
      teacher(i + 1, '3', 7, `${t} 只扣 3 分`)
    })
    expect(rules().filter((r) => r.questionId === '3')).toHaveLength(LIMITS.question)
    expect(learner.view(exam).observations.join()).toContain('已經有 5 條細則')
  })

  it('老師刪掉的自動規則不會自己長回來，除非有新的修正', async () => {
    ai(1, '3', [d('計算', 6)])
    const [r] = teacher(1, '3', 7, '只扣計算分')
    store.removeRule(r!.id, '刪除')
    expect(learner.derive(exam)).toHaveLength(0)
    await new Promise((done) => setTimeout(done, 5))
    ai(2, '3', [d('計算', 6)])
    expect(teacher(2, '3', 7, '只扣計算分')).toHaveLength(1)
  })

  it('可以還原到變動之前', () => {
    ai(1, '3', [d('計算', 6)])
    const [r] = teacher(1, '3', 7, '只扣計算分')
    store.removeRule(r!.id, '刪除')
    expect(store.rules).toHaveLength(0)
    expect(store.restore(store.history.at(-1)!.at)).toBe(true)
    expect(store.rules.map((x) => x.id)).toEqual([r!.id])
  })

  it('存檔後重新讀進來是一樣的', () => {
    ai(1, '3', [d('計算', 6)])
    teacher(1, '3', 7, '只扣計算分')
    store.saveExam(exam)
    const again = new Store(dir)
    expect(again.rules).toEqual(store.rules)
    expect(new Learner(again).view(again.exam()).rules[0]).toMatchObject({ status: 'trial', points: 3 })
  })
})

describe('同一類錯誤分好幾筆扣', () => {
  it('老師的修正算在那一類，規則用總和', () => {
    ai(1, '3', [d('沒過程', 4), d('沒過程', 3)])
    const [r] = teacher(1, '3', 0, '只寫答案沒有過程不給分')
    expect(r).toMatchObject({ type: '沒過程', points: 10 })
    ai(2, '3', [d('沒過程', 4), d('沒過程', 3)])
    expect(learner.targets(r!, exam, paper(1).id).map(([p, qs]) => [p.id, qs])).toEqual([[paper(2).id, ['3']]])
  })

  it('指定是哪一類時，同類的幾筆一起算', () => {
    ai(1, '3', [d('公式', 2), d('計算', 1), d('計算', 2)])
    teacher(1, '3', 6)
    expect(store.attribute(paper(1).id, '3', '計算')).toBe(true)
    expect(paper(1).scores.find((s) => s.questionId === '3')!.fix).toMatchObject({ type: '計算', points: 2 })
  })
})

describe('重複掃描', () => {
  it('圖片一模一樣的考卷記下是哪一份的重複', () => {
    const pages = path.join(store.examDir(exam.id), 'pages')
    fs.mkdirSync(pages, { recursive: true })
    for (let n = 1; n <= 12; n++) fs.writeFileSync(store.pageFile(exam.id, 'student', n), `page-${n % 5}`)
    expect(store.findDuplicates(exam)).toBe(7)
    expect(paper(6).dupOf).toBe(paper(1).id)
    expect(paper(1).dupOf).toBeNull()
  })
})
