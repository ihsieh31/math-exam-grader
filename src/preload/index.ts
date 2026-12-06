import { contextBridge, ipcRenderer } from 'electron'
import type { AppState, DrawSpec } from '../shared/types'

const channels = [
  'getState', 'setPaneCount', 'setActiveExam', 'pickPdf', 'readFile', 'createExam', 'savePage', 'finalizeExam', 'abortExam',
  'deleteExam', 'renameExam', 'setAnswerKey', 'teacherScore', 'teacherInfo', 'attribute', 'explain', 'confirm', 'regrade',
  'pausePane', 'resumePane', 'hold', 'using', 'tell', 'ruleAction', 'restoreRules', 'copyGuide', 'exportExcel', 'openDataDir'
] as const

const api: Record<string, (...args: unknown[]) => Promise<unknown>> = {}
for (const ch of channels) api[ch] = (...args) => ipcRenderer.invoke(ch, ...args)

const listen = <T extends unknown[]>(ch: string, cb: (...args: T) => void) => {
  const fn = (_: unknown, ...args: T) => cb(...args)
  ipcRenderer.on(ch, fn as never)
  return () => void ipcRenderer.removeListener(ch, fn as never)
}

contextBridge.exposeInMainWorld('api', {
  ...api,
  onState: (cb: (s: AppState) => void) => listen('state', cb),
  onMenu: (cb: (id: string) => void) => listen('menu', cb),
  onDraw: (cb: (id: number, spec: DrawSpec) => void) => {
    const off = listen('draw', cb)
    ipcRenderer.send('drawReady')
    return off
  },
  drawn: (id: number, data: Uint8Array | null, error?: string) => ipcRenderer.send('drawn', id, data, error),
  onImport: (cb: (id: number, req: { name: string; student: string; answer: string }) => void) => listen('import', cb),
  imported: (id: number, result: unknown, error?: string) => ipcRenderer.send('imported', id, result, error)
})
