import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, net, Notification, powerSaveBlocker, protocol, screen, shell, type Rectangle } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Store } from './store'
import { Agent, type ImportResult } from './agent'
import { serveAgent } from './server'
import { exportExam } from './excel'
import type { AppState, DrawSpec, ErrorType, PaneCount, Question, RuleLevel } from '../shared/types'

const { GRADER_DATA_DIR, GRADE_AGENT_CONF } = process.env
app.setPath('userData', path.join(app.getPath('appData'), '數學考卷批改'))
protocol.registerSchemesAsPrivileged([{ scheme: 'grader', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }])

let win: BrowserWindow | null = null
let store: Store
let agent: Agent

const resource = (name: string) => (app.isPackaged ? path.join(process.resourcesPath, name) : path.join(app.getAppPath(), name))
const command = () => resource('grade')
const guide = () => fs.readFileSync(resource('AI操作說明.md'), 'utf8').replaceAll('{GRADE}', command())

function state(): AppState {
  return {
    settings: store.settings,
    exams: store.summaries(),
    activeExam: store.exam(),
    jobs: agent.view(),
    seats: agent.seatsTaken(),
    held: agent.held,
    learning: agent.learner.view(store.exam()),
    dataDir: store.dataDir,
    command: command()
  }
}

function broadcast() {
  win?.webContents.send('state', state())
  const exam = store.exam()
  const working = agent.jobs.length > 0 && !agent.held
  win?.setProgressBar(working && exam?.papers.length ? exam.papers.filter((p) => p.status === 'graded').length / exam.papers.length : -1)
  keepAwake(working)
}

let awake = -1
/** AI 工作時不讓電腦睡著 */
function keepAwake(on: boolean) {
  if (on && awake < 0) awake = powerSaveBlocker.start('prevent-app-suspension')
  else if (!on && awake >= 0) {
    powerSaveBlocker.stop(awake)
    awake = -1
  }
}

/** 老師在看別的 app 時才通知 */
function callUser(title: string, body: string) {
  if (!win || win.isFocused() || GRADER_DATA_DIR) return
  app.dock?.bounce('informational')
  const n = new Notification({ title, body })
  n.on('click', () => win?.show())
  n.show()
}

// ---------- 請畫面畫圖給 AI ----------
let drawId = 0
const drawing = new Map<number, { done: (b: Buffer) => void; fail: (e: Error) => void }>()
let ready = Promise.withResolvers<void>()
ipcMain.on('drawReady', () => ready.resolve())
ipcMain.on('drawn', (_e, id: number, data: Uint8Array | null, error?: string) => {
  const w = drawing.get(id)
  drawing.delete(id)
  if (data) w?.done(Buffer.from(data))
  else w?.fail(new Error(error ?? '畫圖失敗'))
})
// ---------- 請畫面轉換 PDF，建立考試 ----------
let importId = 0
const importing = new Map<number, { done: (r: ImportResult) => void; fail: (e: Error) => void }>()
ipcMain.on('imported', (_e, id: number, result: ImportResult | null, error?: string) => {
  const w = importing.get(id)
  importing.delete(id)
  if (result) w?.done(result)
  else w?.fail(new Error(error ?? '轉換失敗'))
})
async function importExam(name: string, student: string, answer: string): Promise<ImportResult> {
  await ready.promise
  const id = ++importId
  return new Promise((done, fail) => {
    importing.set(id, { done, fail })
    win!.webContents.send('import', id, { name, student, answer })
  })
}

async function draw(spec: DrawSpec): Promise<Buffer> {
  await ready.promise
  const id = ++drawId
  return new Promise((done, fail) => {
    drawing.set(id, { done, fail })
    win!.webContents.send('draw', id, spec)
  })
}

function registerIpc() {
  const h = (ch: string, fn: (...args: any[]) => unknown) => ipcMain.handle(ch, (_e, ...args) => fn(...args))
  h('getState', state)
  h('setPaneCount', (n: PaneCount) => store.setPaneCount(n))
  h('setActiveExam', (id: string | null) => {
    if (agent.jobs.length) return false
    store.setActiveExam(id)
    return true
  })
  h('pickPdf', async (title: string) => {
    const r = await dialog.showOpenDialog(win!, { title, message: title, properties: ['openFile'], filters: [{ name: 'PDF', extensions: ['pdf'] }] })
    if (r.canceled || !r.filePaths[0]) return null
    return { path: r.filePaths[0], name: path.basename(r.filePaths[0]) }
  })
  h('readFile', (p: string) => fs.readFileSync(p))
  h('createExam', (name: string, s: string, a: string) => store.createExam(name, s, a))
  h('savePage', (examId: string, kind: 'student' | 'answer', page: number, data: Uint8Array) => store.savePageImage(examId, kind, page, Buffer.from(data)))
  h('finalizeExam', (examId: string, s: number, a: number) => store.finalizeExam(examId, s, a))
  h('abortExam', (examId: string) => store.dropExam(examId))
  h('deleteExam', async (examId: string) => {
    const exam = store.exams.get(examId)
    const r = await dialog.showMessageBox(win!, {
      type: 'warning',
      buttons: ['取消', '刪除'],
      defaultId: 0,
      cancelId: 0,
      message: `刪除「${exam?.name}」？`,
      detail: '考卷圖片、分數和這份考試專屬的規則都會刪掉，無法復原。通用規則不受影響。'
    })
    if (r.response !== 1) return false
    if (store.settings.activeExamId === examId && agent.jobs.length) return false
    store.dropExam(examId)
    return true
  })
  h('renameExam', (id: string, name: string) => store.renameExam(id, name))
  h('setAnswerKey', (q: Question[], confirmed: boolean) => store.setAnswerKey(q, confirmed))
  h('teacherScore', (paperId: string, questionId: string, score: number) => {
    agent.touch(paperId)
    store.teacherScore(paperId, questionId, score)
    agent.learn(paperId)
  })
  h('attribute', (paperId: string, questionId: string, type: ErrorType) => {
    const ok = store.attribute(paperId, questionId, type)
    if (ok) agent.learn(paperId)
    return ok
  })
  h('explain', (paperId: string, questionIds: string[], reason: string) => agent.explain(paperId, questionIds, reason))
  h('teacherInfo', (paperId: string, patch: { seat?: string; name?: string }) => {
    agent.touch(paperId)
    store.teacherInfo(paperId, patch)
  })
  h('confirm', (paperId: string, confirmed: boolean) => {
    if (confirmed) agent.release(paperId)
    store.confirm(paperId, confirmed)
    // 老師確認沒改也是證據：規則可能因此確立，或升成整份考試的原則
    agent.learn()
  })
  h('regrade', (paperId: string, note: string) => store.regrade(paperId, note))
  h('pausePane', (pane: number) => agent.pausePane(pane))
  h('resumePane', (pane: number, reason: string) => agent.resume(pane, reason))
  h('hold', (held: boolean) => agent.hold(held))
  h('using', (paperId: string | null) => (agent.using = paperId))
  h('tell', (text: string, level: RuleLevel) => agent.tell(text, level, 'teacher'))
  h('ruleAction', (id: string, action: string, arg?: unknown) => {
    const rule = store.rules.find((r) => r.id === id)
    if (!rule) return
    const st = agent.learner.stats(rule)
    switch (action) {
      case 'delete':
        return store.removeRule(id, `刪除 ${id}`)
      // 被老師改掉的那幾份是例外，規則繼續用
      case 'exception':
        return store.updateRule(id, { exceptions: [...rule.exceptions, ...st.disputes.map((d) => d.key)] }, `${id}：那幾份是例外`)
      // 規則改成老師最新的扣法
      case 'adopt': {
        const points = Number(arg)
        if (!Number.isFinite(points) || points < 0) return
        return store.updateRule(id, { points, at: Date.now(), text: rule.text.replace(/扣 [\d.]+ 分|不扣分/, points === 0 ? '不扣分' : `扣 ${points} 分`), exceptions: [...rule.exceptions, ...st.disputes.map((d) => d.key)] }, `${id}：改成扣 ${points} 分`)
      }
      case 'establish':
        return store.updateRule(id, { forced: true }, `${id}：直接確立`)
      case 'accept':
        return store.updateRule(id, { suggested: undefined }, `${id}：同意建議`)
      case 'general':
        return store.updateRule(id, { level: 'general', questionId: undefined, suggested: undefined }, `${id}：改成所有考試都用`)
      case 'text': {
        const text = String(arg ?? '').trim()
        if (text) store.updateRule(id, { text }, `${id}：改寫`)
      }
    }
  })
  h('restoreRules', (at: number) => store.restore(at))
  h('copyGuide', (pane?: number) => {
    const mine = pane
      ? `你是「第 ${pane} 格」的 AI，只負責 App 裡的這一格。領考卷一律執行 \`"${command()}" next ${pane}\`，不要開子代理，也不要做別格。其他照下面的說明。\n\n`
      : ''
    clipboard.writeText(mine + guide())
  })
  h('exportExcel', async () => {
    const exam = store.exam()
    if (!exam) return null
    const r = await dialog.showSaveDialog(win!, {
      defaultPath: path.join(app.getPath('downloads'), `${exam.name}-成績.xlsx`),
      filters: [{ name: 'Excel', extensions: ['xlsx'] }]
    })
    if (r.canceled || !r.filePath) return null
    await exportExam(exam, r.filePath)
    shell.showItemInFolder(r.filePath)
    return r.filePath
  })
  h('openDataDir', () => shell.openPath(store.dataDir))
}

function buildMenu(): Menu {
  const send = (id: string, label: string, accelerator?: string): Electron.MenuItemConstructorOptions => ({ id, label, accelerator, click: () => win?.webContents.send('menu', id) })
  const line: Electron.MenuItemConstructorOptions = { type: 'separator' }
  return Menu.buildFromTemplate([
    { role: 'appMenu' },
    { label: '檔案', submenu: [send('newExam', '新增考試…', 'Cmd+N'), send('export', '匯出成績…', 'Cmd+E'), line, send('dataDir', '打開資料夾'), line, { role: 'close', label: '關閉視窗' }] },
    { label: '編輯', submenu: [{ role: 'undo', label: '復原' }, { role: 'redo', label: '重做' }, line, { role: 'cut', label: '剪下' }, { role: 'copy', label: '拷貝' }, { role: 'paste', label: '貼上' }, { role: 'selectAll', label: '全選' }] },
    {
      label: '顯示方式',
      submenu: [send('browse', '瀏覽', 'Cmd+1'), send('one', '1 格', 'Cmd+2'), send('four', '4 格', 'Cmd+3'), send('eight', '8 格', 'Cmd+4'), line, send('key', '答案配分', 'Cmd+K'), send('learn', '規則', 'Cmd+L'), line, { role: 'togglefullscreen', label: '全螢幕' }]
    },
    { label: '前往', submenu: [send('prev', '上一份', 'Cmd+['), send('next', '下一份', 'Cmd+]'), line, send('review', '檢查 AI 的成果', 'Cmd+J')] },
    { label: 'AI', submenu: [send('connect', '連接 AI'), send('hold', '暫停或繼續全部 AI', 'Cmd+.')] },
    { role: 'windowMenu', label: '視窗' },
    { role: 'help', label: '說明', submenu: [send('keys', '快速鍵', 'Cmd+/')] }
  ])
}

const boundsFile = () => path.join(app.getPath('userData'), 'window.json')
/** 上次的視窗位置。螢幕已經拔掉時用預設大小 */
function lastBounds(): Partial<Rectangle> {
  try {
    const b: Rectangle = JSON.parse(fs.readFileSync(boundsFile(), 'utf8'))
    const { workArea: w } = screen.getDisplayMatching(b)
    const seen = b.x < w.x + w.width - 200 && b.x + b.width > w.x + 200 && b.y >= w.y - 10 && b.y < w.y + w.height - 100
    return seen ? b : {}
  } catch {
    return {}
  }
}

function createWindow() {
  ready = Promise.withResolvers<void>()
  win = new BrowserWindow({
    width: 1500,
    height: 940,
    ...lastBounds(),
    minWidth: 1000,
    minHeight: 640,
    show: false,
    title: '數學考卷批改',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#161618' : '#dcdcdf',
    titleBarStyle: 'hiddenInset',
    webPreferences: { preload: path.join(__dirname, '../preload/index.js'), sandbox: false, contextIsolation: true, backgroundThrottling: false }
  })
  win.on('close', () => {
    try {
      fs.writeFileSync(boundsFile(), JSON.stringify(win!.getNormalBounds()))
    } catch (e) {
      console.error(e)
    }
  })
  win.on('closed', () => (win = null))
  // 測試時不搶走使用者正在用的視窗
  win.once('ready-to-show', () => (GRADER_DATA_DIR ? win?.showInactive() : win?.show()))
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(path.join(__dirname, '../renderer/index.html'))
}

// 兩個視窗同時寫入會蓋掉彼此的分數
if (!app.requestSingleInstanceLock()) app.exit()
app.on('second-instance', () => {
  if (win?.isMinimized()) win.restore()
  win?.focus()
})

app.whenReady().then(async () => {
  store = new Store(GRADER_DATA_DIR || path.join(app.getPath('userData'), 'data'))
  agent = new Agent(store, draw, callUser, guide, importExam)
  store.on('changed', broadcast)
  Menu.setApplicationMenu(buildMenu())
  protocol.handle('grader', async (req) => {
    const u = new URL(req.url)
    const [examId, file] = u.pathname.split('/').filter(Boolean).map(decodeURIComponent)
    if (!examId || !file || !/^(student|answer)-\d+\.jpg$/.test(file) || examId.includes('..')) return new Response('bad request', { status: 400 })
    const res = await net.fetch(pathToFileURL(path.join(store.examDir(examId), 'pages', file)).toString())
    // 畫給 AI 看的圖要讀回畫布的內容，所以允許跨來源
    return new Response(res.body, { status: res.status, headers: { 'Content-Type': 'image/jpeg', 'Access-Control-Allow-Origin': '*' } })
  })
  registerIpc()
  createWindow()
  await serveAgent(GRADE_AGENT_CONF || path.join(app.getPath('userData'), 'agent.conf'), (args, isThere) => agent.run(args, isThere))
  setInterval(() => agent.expire(), 30_000)
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow())
})

// AI 要靠視窗畫圖，視窗關掉就結束
app.on('window-all-closed', () => app.quit())
