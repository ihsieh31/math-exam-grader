import { useState } from 'react'
import { api } from './api'
import { importExam } from './importer'
import { say } from './ui'

type File = { path: string; name: string } | null

export default function NewExam({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('')
  const [student, setStudent] = useState<File>(null)
  const [answer, setAnswer] = useState<File>(null)
  const [progress, setProgress] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const pick = async (title: string, set: (f: File) => void) => {
    const f = await api.pickPdf(title)
    if (f) set(f)
  }

  const create = async () => {
    if (!student || !answer) return
    setError(null)
    const examName = name.trim() || student.name.replace(/\.pdf$/i, '')
    try {
      const { dups } = await importExam(examName, student.path, answer.path, setProgress)
      if (dups) say(`有 ${dups} 份和其他份是同一張圖（可能重複掃描），到「瀏覽 → 重複掃描」看看`, { caution: true })
      onClose()
    } catch (e) {
      setError(`轉換失敗：${e instanceof Error ? e.message : String(e)}`)
      setProgress(null)
    }
  }

  return (
    <div className="modal-bg">
      <div className="modal">
        <h2>新增考試</h2>
        <label>
          考試名稱
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：高二 第三次段考 2年3班" autoFocus />
        </label>
        <div className="file-row">
          <button onClick={() => pick('選擇全班學生考卷掃描 PDF', setStudent)}>選擇學生考卷 PDF</button>
          <span>{student?.name ?? '每位學生一頁，頁面上有手寫姓名與座號'}</span>
        </div>
        <div className="file-row">
          <button onClick={() => pick('選擇解答卷 PDF', setAnswer)}>選擇解答卷 PDF</button>
          <span>{answer?.name ?? '含每題答案與配分'}</span>
        </div>
        {progress && <div className="progress">{progress}</div>}
        {error && <div className="error">{error}</div>}
        <div className="actions">
          <button onClick={onClose} disabled={!!progress}>
            取消
          </button>
          <button className="primary" onClick={create} disabled={!student || !answer || !!progress}>
            建立
          </button>
        </div>
      </div>
    </div>
  )
}
