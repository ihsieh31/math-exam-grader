import { api } from './api'
import { renderPdf } from './pdf'

/** 把兩份 PDF 轉成圖片，建立一份考試。失敗時清掉做到一半的考試 */
export async function importExam(name: string, studentPath: string, answerPath: string, onProgress: (text: string) => void = () => {}) {
  const base = (p: string) => p.split('/').pop() ?? p
  const id = await api.createExam(name, base(studentPath), base(answerPath))
  try {
    onProgress('讀取解答卷…')
    const answers = await renderPdf(await api.readFile(answerPath), async (i, jpg, n) => {
      onProgress(`轉換解答卷 ${i}/${n}`)
      await api.savePage(id, 'answer', i, jpg)
    })
    onProgress('讀取學生考卷…')
    const students = await renderPdf(await api.readFile(studentPath), async (i, jpg, n) => {
      onProgress(`轉換學生考卷 ${i}/${n}`)
      await api.savePage(id, 'student', i, jpg)
    })
    const dups = await api.finalizeExam(id, students, answers)
    return { id, students, answers, dups }
  } catch (e) {
    await api.abortExam(id)
    throw e
  }
}
