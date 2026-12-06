import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { cleanOld, type Reply } from './agent'

/**
 * 讓本機的 AI 用 grade 指令操作。只接受這台電腦、而且帶著每次啟動重新產生的金鑰。
 * conf 是給 curl 讀的設定檔，只有使用者自己能讀
 */
export async function serveAgent(conf: string, run: (args: string[], isThere: () => boolean) => Promise<Reply>): Promise<void> {
  const key = `Bearer ${randomBytes(24).toString('hex')}`
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.headers.authorization !== key) return void res.writeHead(403).end()
    let gone = false
    res.on('close', () => {
      if (!res.writableEnded) gone = true
    })
    try {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const form = new URLSearchParams(Buffer.concat(chunks).toString())
      if (form.has('ping')) return void res.writeHead(204).end()
      const { text, images = [], failed } = await run(form.getAll('a'), () => !gone)
      const out: string[] = []
      if (images.length) {
        const cwd = form.get('dir') ?? ''
        if (!path.isAbsolute(cwd)) throw new Error('缺少工作資料夾')
        // 放在 AI 的工作資料夾，讀圖才不用另外授權
        const dir = path.join(cwd, '.grade')
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(path.join(dir, '.gitignore'), '*\n')
        cleanOld(dir)
        for (const { name, title, jpeg } of images) {
          const file = path.join(dir, path.basename(name))
          fs.writeFileSync(file, jpeg)
          out.push(`圖片（${title}）：${file}`)
        }
      }
      res.writeHead(failed ? 400 : 200, { 'Content-Type': 'text/plain; charset=utf-8' }).end([...out, text].filter(Boolean).join('\n') + '\n')
    } catch (e) {
      console.error(e)
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end(`App 發生錯誤：${(e as Error).message}\n`)
    }
  })
  server.requestTimeout = 0
  server.headersTimeout = 0
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as AddressInfo
  fs.mkdirSync(path.dirname(conf), { recursive: true })
  fs.rmSync(conf, { force: true })
  fs.writeFileSync(conf, `url = "http://127.0.0.1:${port}/"\nheader = "Authorization: ${key}"\nnoproxy = "*"\n`, { mode: 0o600 })
  process.on('exit', () => fs.rmSync(conf, { force: true }))
}
