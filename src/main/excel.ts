import ExcelJS from 'exceljs'
import type { Exam } from '../shared/types'

const CONF: Record<string, string> = { high: '高', medium: '中', low: '低（需複查）' }

export async function exportExam(exam: Exam, file: string) {
  const wb = new ExcelJS.Workbook()
  const papers = [...exam.papers].sort((a, b) => {
    const na = parseInt(a.seat, 10)
    const nb = parseInt(b.seat, 10)
    if (isNaN(na) || isNaN(nb)) return a.page - b.page
    return na - nb
  })
  const max = exam.answerKey.reduce((a, q) => a + q.maxScore, 0)

  const ws = wb.addWorksheet('成績')
  ws.columns = [
    { header: '座號', key: 'seat', width: 8 },
    { header: '姓名', key: 'name', width: 12 },
    { header: '頁碼', key: 'page', width: 6 },
    ...exam.answerKey.map((q) => ({ header: `${q.label}(${q.maxScore})`, key: `q_${q.id}`, width: 10 })),
    { header: `總分(${max})`, key: 'total', width: 10 },
    { header: '信心', key: 'conf', width: 12 },
    { header: '老師確認', key: 'confirmed', width: 10 },
    { header: '老師改過', key: 'edited', width: 10 },
    { header: 'AI 疑問', key: 'doubt', width: 30 },
    { header: '評語', key: 'summary', width: 50 }
  ]
  for (const p of papers) {
    const row: Record<string, unknown> = {
      seat: p.seat,
      name: p.name,
      page: p.page,
      total: p.total,
      conf: p.confidence ? CONF[p.confidence] : '',
      confirmed: p.confirmed ? '已確認' : p.status === 'graded' ? '未確認' : '未批改',
      edited: p.scores.some((s) => s.by === 'teacher') ? '是' : '',
      doubt: p.doubt,
      summary: p.summary
    }
    for (const s of p.scores) row[`q_${s.questionId}`] = s.score
    const r = ws.addRow(row)
    if (!p.confirmed) r.getCell('confirmed').font = { color: { argb: 'FFB45309' } }
    if (p.confidence === 'low') r.getCell('conf').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFE0E0' } }
  }
  ws.getRow(1).font = { bold: true }
  ws.views = [{ state: 'frozen', ySplit: 1, xSplit: 2 }]

  const detail = wb.addWorksheet('給分理由')
  detail.columns = [
    { header: '座號', key: 'seat', width: 8 },
    { header: '姓名', key: 'name', width: 12 },
    { header: '題目', key: 'q', width: 10 },
    { header: '得分', key: 'score', width: 8 },
    { header: '滿分', key: 'max', width: 8 },
    { header: '誰給的', key: 'by', width: 8 },
    { header: '理由', key: 'comment', width: 80 }
  ]
  const label = new Map(exam.answerKey.map((q) => [q.id, q.label]))
  for (const p of papers)
    for (const s of p.scores)
      detail.addRow({ seat: p.seat, name: p.name, q: label.get(s.questionId) ?? s.questionId, score: s.score, max: s.maxScore, by: s.by === 'teacher' ? '老師' : 'AI', comment: s.comment })
  detail.getRow(1).font = { bold: true }

  await wb.xlsx.writeFile(file)
}
