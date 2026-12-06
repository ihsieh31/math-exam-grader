export type PaneCount = 1 | 4 | 8
/** 頁面上的範圍 [左, 上, 右, 下]，用 0 到 1 表示 */
export type Box = [number, number, number, number]

export interface Question {
  id: string
  label: string
  maxScore: number
  answer: string
  rubric: string
  /** 只寫答案、沒有過程時給幾分。沒填表示老師沒規定 */
  answerOnly?: number
}

/** 扣分的種類。AI 每一筆扣分都要標一種，App 才能統計老師怎麼改 */
export const ERROR_TYPES = ['觀念', '公式', '代入', '計算', '沒過程', '沒化簡', '單位', '未完成', '其他'] as const
export type ErrorType = (typeof ERROR_TYPES)[number]

export interface Deduction {
  type: ErrorType
  points: number
  note: string
  /** 這一筆扣分用了哪條規則（代號） */
  rule?: string
}

export interface QuestionScore {
  questionId: string
  score: number
  maxScore: number
  comment: string
  by: 'ai' | 'teacher'
  /** 這一題在頁面上的作答範圍，畫紅筆用 */
  region?: Box
  /** 扣在哪裡。老師改過、又分不出是哪一項時是空的 */
  deductions: Deduction[]
  /** 不是某一筆扣分、而是整題用到的規則 */
  rules?: string[]
  /** 老師改之前 AI 給的分數 */
  was?: { score: number; comment: string; deductions: Deduction[]; rules?: string[]; at: number }
  /** 老師的修正：改的是哪一類錯誤、老師認為那一類該扣幾分、原因。type 是 null 表示分不出來 */
  fix?: { type: ErrorType | null; points: number | null; reason: string }
  /** 重查時 AI 自己改過分數，這是改之前的 */
  prev?: { score: number; at: number }
}

export type Confidence = 'high' | 'medium' | 'low'

export interface Paper {
  id: string
  page: number
  status: 'pending' | 'graded'
  seat: string
  name: string
  scores: QuestionScore[]
  total: number | null
  confidence: Confidence | null
  summary: string
  /** AI 留給老師看的疑問 */
  doubt: string
  /** 老師確認過，整份鎖定 */
  confirmed: boolean
  /** 要重查的題目；'*' 表示全部 */
  recheck: string[] | null
  /** 老師要求重改 */
  regradeNote: string
  gradedAt: string | null
  /** 和哪一份是同一張圖（重複掃描）。null 表示檢查過、沒有重複 */
  dupOf?: string | null
}

export interface Exam {
  id: string
  name: string
  createdAt: string
  studentPdfName: string
  answerPdfName: string
  studentPages: number
  answerPages: number
  answerKey: Question[]
  answerKeyConfirmed: boolean
  papers: Paper[]
}

export type RuleLevel = 'question' | 'exam' | 'general'
/** trial 試行；established 確立；disputed 套用後被老師改掉，等老師決定；suggested App 建議、老師還沒同意 */
export type RuleStatus = 'trial' | 'established' | 'disputed' | 'suggested'

export interface Rule {
  /** 代號，例如 R3。AI 用到規則時寫這個 */
  id: string
  /** question 只用在一題；exam 這份考試；general 所有考試 */
  level: RuleLevel
  examId: string
  examName: string
  questionId?: string
  /** 能用數字核對的規則：這一類錯誤扣幾分（題目細則），或扣配分的幾成（原則） */
  type?: ErrorType
  points?: number
  ratio?: number
  text: string
  /** 老師說的原因 */
  reason?: string
  from: 'teacher' | 'auto' | 'ai'
  /** 自動產生的規則用它辨認是不是同一條 */
  key?: string
  suggested?: boolean
  /** 老師直接確立，不用等三份 */
  forced?: boolean
  /** 老師說「那一份是例外」的考卷 */
  exceptions: string[]
  at: number
}

export interface RuleView extends Rule {
  status: RuleStatus
  /** 第3題、這份考試、所有考試 */
  where: string
  used: number
  agreed: number
  overridden: number
  /** 套用後被老師改掉、還沒處理的考卷 */
  disputes: { key: string; paperId: string; label: string; /** 老師這一份認為該扣幾分 */ points?: number }[]
}

export interface QuestionStat {
  id: string
  label: string
  /** 老師看過幾份 */
  seen: number
  /** 其中改了幾份 */
  changed: number
  up: number
  down: number
  /** 老師有時改高、有時改低：AI 是看不準，不是固定偏一邊 */
  unstable: boolean
  /** 老師看過不少、都沒改 */
  stable: boolean
}

export interface LearningView {
  rules: RuleView[]
  questions: QuestionStat[]
  /** 還不夠證據、只是觀察到的事 */
  observations: string[]
  history: { at: number; label: string }[]
  /** 等老師決定的事有幾件 */
  waiting: number
  limits: Record<RuleLevel, number>
}

export interface JobView {
  pane: number
  paperId: string
  task: 'grade' | 'recheck' | 'regrade'
  stage: string
  paused: boolean
  quiet: boolean
  upcoming: string | null
}

export interface Settings {
  paneCount: PaneCount
  activeExamId: string | null
}

export interface ExamSummary {
  id: string
  name: string
  createdAt: string
  total: number
  graded: number
  confirmed: number
}

export interface AppState {
  settings: Settings
  exams: ExamSummary[]
  activeExam: Exam | null
  jobs: JobView[]
  /** 有 AI 剛來過、還替它留著的格子 */
  seats: number[]
  held: boolean
  learning: LearningView
  dataDir: string
  command: string
}

/** 主程式請畫面畫給 AI 看的圖 */
export type DrawSpec =
  | { kind: 'page'; examId: string; page: number; source: 'student' | 'answer'; scores?: QuestionScore[]; total?: string; area?: Box; old?: { region: Box; text: string } }

export const PANE_NAMES = ['1', '2', '3', '4', '5', '6', '7', '8']
