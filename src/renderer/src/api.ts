import type { AppState, DrawSpec, ErrorType, PaneCount, Paper, Question, RuleLevel } from '../../shared/types'

export interface Api {
  getState(): Promise<AppState>
  onState(cb: (s: AppState) => void): () => void
  onMenu(cb: (id: string) => void): () => void
  onDraw(cb: (id: number, spec: DrawSpec) => void): () => void
  drawn(id: number, data: Uint8Array | null, error?: string): void
  /** AI 用 grade new 建立考試時，由畫面轉換 PDF */
  onImport(cb: (id: number, req: { name: string; student: string; answer: string }) => void): () => void
  imported(id: number, result: { id: string; students: number; answers: number; dups: number } | null, error?: string): void
  setPaneCount(n: PaneCount): Promise<void>
  setActiveExam(id: string | null): Promise<boolean>
  pickPdf(title: string): Promise<{ path: string; name: string } | null>
  readFile(path: string): Promise<Uint8Array>
  createExam(name: string, studentPdfName: string, answerPdfName: string): Promise<string>
  savePage(examId: string, kind: 'student' | 'answer', page: number, data: Uint8Array): Promise<void>
  finalizeExam(examId: string, studentPages: number, answerPages: number): Promise<number>
  abortExam(examId: string): Promise<void>
  deleteExam(examId: string): Promise<boolean>
  renameExam(id: string, name: string): Promise<void>
  setAnswerKey(q: Question[], confirmed: boolean): Promise<void>
  teacherScore(paperId: string, questionId: string, score: number): Promise<void>
  /** AI 扣了好幾類時，指出改的是哪一類 */
  attribute(paperId: string, questionId: string, type: ErrorType): Promise<boolean>
  /** 說明為什麼這樣改。只會用在同一題、同樣的錯誤 */
  explain(paperId: string, questionIds: string[], reason: string): Promise<void>
  teacherInfo(paperId: string, patch: { seat?: string; name?: string }): Promise<void>
  confirm(paperId: string, confirmed: boolean): Promise<void>
  regrade(paperId: string, note: string): Promise<void>
  pausePane(pane: number): Promise<void>
  resumePane(pane: number, reason: string): Promise<void>
  hold(held: boolean): Promise<void>
  using(paperId: string | null): Promise<void>
  /** 對所有 AI 說的話：這份考試的原則，或所有考試的原則 */
  tell(text: string, level: RuleLevel): Promise<unknown>
  ruleAction(id: string, action: 'delete' | 'exception' | 'adopt' | 'establish' | 'accept' | 'general' | 'text', arg?: unknown): Promise<void>
  restoreRules(at: number): Promise<boolean>
  copyGuide(pane?: number): Promise<void>
  exportExcel(): Promise<string | null>
  openDataDir(): Promise<void>
}

export const api = (window as unknown as { api: Api }).api

export const pageUrl = (examId: string, kind: 'student' | 'answer', page: number) =>
  `grader://page/${encodeURIComponent(examId)}/${kind}-${String(page).padStart(3, '0')}.jpg`

export const paperLabel = (p: Paper) => (p.seat || p.name ? `${p.seat && p.seat !== '?' ? `${p.seat} 號 ` : ''}${p.name}`.trim() : `第 ${p.page} 頁`)
