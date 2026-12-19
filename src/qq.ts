/** 复用官方 QQ 插件：解析身份、发文本、发语音（纯 HTTP，不建 WS）。 */

import { readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import type { AddonConfig } from './types.ts'

export const TAG = '[qqbot-addons]'

export function info(message: string): void {
  console.log(`${TAG} ${message}`)
}

export function warn(message: string): void {
  console.warn(`${TAG} ${message}`)
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function readTextFile(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
}

export function dshHome(): string {
  const fromEnv = process.env.DSH_HOME
  return fromEnv !== undefined && fromEnv !== '' ? fromEnv : join(homedir(), '.dsh')
}

/** 官方 QQ 插件的状态目录（默认 ~/.dsh-qqbot）；DSH_QQBOT_HOME 用于测试时指向临时目录。 */
export function qqbotHome(): string {
  const fromEnv = process.env.DSH_QQBOT_HOME
  return fromEnv !== undefined && fromEnv !== '' ? fromEnv : join(homedir(), '.dsh-qqbot')
}

// ── 从官方 QQ 插件读取身份与会话映射 ──

export interface PrefsSummary {
  appIds: string[]
  openids: string[]
  boundSessions: Set<string>
}

/** 官方插件把 QQ 消息路由进去的会话；键形如 `qqbot:<appId>:<scope>:<peerId>`。 */
export function readPrefs(): PrefsSummary {
  const summary: PrefsSummary = { appIds: [], openids: [], boundSessions: new Set<string>() }
  const raw = readTextFile(join(qqbotHome(), 'model-prefs.json'))
  if (raw === undefined) return summary
  let data: { sessionIds?: Record<string, unknown> }
  try {
    data = JSON.parse(raw) as { sessionIds?: Record<string, unknown> }
  } catch {
    return summary
  }
  for (const [key, value] of Object.entries(data.sessionIds ?? {})) {
    const parts = key.split(':')
    if (parts.length >= 4 && parts[0] === 'qqbot') {
      if (parts[1] !== undefined && parts[1] !== '') summary.appIds.push(parts[1])
      if (parts[3] !== undefined && parts[3] !== '') summary.openids.push(parts[3])
    }
    if (typeof value === 'string' && value !== '') summary.boundSessions.add(value)
  }
  return summary
}

export interface PatchQQBot {
  appId: string
  appSecret: string
  c2cAllow: string[]
  /** 官方插件配置里的会话工作目录，新建会话默认用它。 */
  cwd: string
  file: string
}

/** 从 profile 的 cordis.patch.yml 里抠出 `- id: im-qqbot` 那条的配置。 */
export function readPatchCredentials(): PatchQQBot | undefined {
  const home = dshHome()
  const fromEnv = process.env.DSH_PROFILE
  let profiles: string[]
  if (fromEnv !== undefined && fromEnv !== '') {
    profiles = [fromEnv]
  } else {
    try {
      profiles = readdirSync(join(home, 'profiles'))
    } catch {
      return undefined
    }
  }
  for (const profile of profiles) {
    const file = join(home, 'profiles', profile, 'cordis.patch.yml')
    const text = readTextFile(file)
    if (text === undefined) continue
    const lines = text.split('\n')
    const start = lines.findIndex((line) => /^\s*-\s*id:\s*im-qqbot\s*$/.test(line))
    if (start < 0) continue
    let appId = ''
    let appSecret = ''
    let cwd = ''
    const c2cAllow: string[] = []
    let inAllow = false
    for (let index = start + 1; index < lines.length; index += 1) {
      const line = lines[index] ?? ''
      if (/^-\s*id:/.test(line)) break
      const idMatch = /^\s*appId:\s*["']?([^"'\s]+)["']?\s*$/.exec(line)
      if (idMatch !== null) {
        appId = idMatch[1] ?? ''
        inAllow = false
        continue
      }
      const secretMatch = /^\s*appSecret:\s*["']?([^"'\s]+)["']?\s*$/.exec(line)
      if (secretMatch !== null) {
        appSecret = secretMatch[1] ?? ''
        inAllow = false
        continue
      }
      const cwdMatch = /^\s*cwd:\s*["']?([^"']+?)["']?\s*$/.exec(line)
      if (cwdMatch !== null) {
        cwd = (cwdMatch[1] ?? '').replace(/^~(?=\/)/, homedir())
        inAllow = false
        continue
      }
      if (/^\s*c2cAllow:\s*$/.test(line)) {
        inAllow = true
        continue
      }
      if (inAllow) {
        const itemMatch = /^\s*-\s*["']?([^"'\s]+)["']?\s*$/.exec(line)
        if (itemMatch !== null) {
          c2cAllow.push(itemMatch[1] ?? '')
          continue
        }
        inAllow = false
      }
    }
    if (appId !== '' && appSecret !== '') return { appId, appSecret, c2cAllow, cwd, file }
  }
  return undefined
}

export interface QQIdentity {
  appId: string
  appSecret: string
  openid: string
  boundSessions: Set<string>
  source: string
}

export function discoverIdentity(
  config: AddonConfig,
  prefs: PrefsSummary,
  patch: PatchQQBot | undefined,
): QQIdentity | undefined {
  const appId = config.appId !== '' ? config.appId : (prefs.appIds[0] ?? patch?.appId ?? '')
  const appSecret = config.appSecret !== '' ? config.appSecret : (patch?.appSecret ?? '')
  const candidates = config.openid !== ''
    ? [config.openid]
    : [...new Set([...prefs.openids, ...(patch?.c2cAllow ?? [])].filter((value) => value !== ''))]
  const openid = candidates[0] ?? ''
  if (appId === '' || appSecret === '' || openid === '') return undefined
  const source = config.appId !== '' ? '插件配置' : patch !== undefined ? patch.file : 'model-prefs.json'
  return { appId, appSecret, openid, boundSessions: prefs.boundSessions, source }
}

// ── WAV ──

/** 把 16-bit 单声道 PCM 包成 WAV；QQ 的语音上传接受 wav（平台自己转码）。 */
export function pcmToWav(pcm: Uint8Array, sampleRate: number): Uint8Array {
  const header = new Uint8Array(44)
  const view = new DataView(header.buffer)
  const writeAscii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) header[offset + i] = text.charCodeAt(i)
  }
  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + pcm.byteLength, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true) // PCM 块大小
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // 单声道
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true) // 字节率
  view.setUint16(32, 2, true) // 块对齐
  view.setUint16(34, 16, true) // 位深
  writeAscii(36, 'data')
  view.setUint32(40, pcm.byteLength, true)
  const out = new Uint8Array(44 + pcm.byteLength)
  out.set(header, 0)
  out.set(pcm, 44)
  return out
}

export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step))
  }
  return btoa(binary)
}

// ── 客户端 ──

interface TokenResponse {
  access_token?: unknown
  expires_in?: unknown
}

export interface SendStats {
  text: number
  voice: number
  failed: number
  lastError?: string
}

export class QQClient {
  private readonly maxPerMinute: number
  private readonly sendDelayMs: number
  private readonly resolveIdentity: () => QQIdentity | undefined
  private identity?: QQIdentity
  private identityCheckedAt = 0
  private token?: string
  private tokenAppId = ''
  private tokenExpiresAt = 0
  private sentAt: number[] = []
  private chain: Promise<void> = Promise.resolve()
  readonly stats: SendStats = { text: 0, voice: 0, failed: 0 }

  constructor(config: AddonConfig, resolveIdentity: () => QQIdentity | undefined) {
    this.maxPerMinute = config.maxPerMinute
    this.sendDelayMs = config.sendDelayMs
    this.resolveIdentity = resolveIdentity
  }

  /** 身份可能随官方插件 `/new` 或改配置变化，缓存 30 秒。 */
  current(): QQIdentity | undefined {
    if (this.identity === undefined || Date.now() - this.identityCheckedAt > 30_000) {
      this.identity = this.resolveIdentity()
      this.identityCheckedAt = Date.now()
    }
    return this.identity
  }

  get ready(): boolean {
    return this.current() !== undefined
  }

  private async accessToken(identity: QQIdentity): Promise<string> {
    if (this.token !== undefined && this.tokenAppId === identity.appId && Date.now() < this.tokenExpiresAt - 60_000) {
      return this.token
    }
    const response = await fetch('https://bots.qq.com/app/getAppAccessToken', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ appId: identity.appId, clientSecret: identity.appSecret }),
    })
    const payload = (await response.json().catch(() => ({}))) as TokenResponse
    if (typeof payload.access_token !== 'string' || payload.access_token === '') {
      throw new Error(`getAppAccessToken 失败: ${JSON.stringify(payload)}`)
    }
    this.token = payload.access_token
    this.tokenAppId = identity.appId
    this.tokenExpiresAt = Date.now() + Number(payload.expires_in ?? 7200) * 1000
    return this.token
  }

  private async throttle(): Promise<void> {
    for (;;) {
      const now = Date.now()
      this.sentAt = this.sentAt.filter((at) => now - at < 60_000)
      if (this.sentAt.length < this.maxPerMinute) {
        this.sentAt.push(now)
        return
      }
      const oldest = this.sentAt[0] ?? now
      const wait = 60_000 - (now - oldest) + 50
      info(`限速等待 ${wait}ms（一分钟已发 ${this.sentAt.length} 条）`)
      await sleep(wait)
    }
  }

  private async sendTextNow(text: string): Promise<void> {
    const identity = this.current()
    if (identity === undefined) throw new Error('没有可用的 QQ 发送身份')
    await this.throttle()
    const token = await this.accessToken(identity)
    const response = await fetch(`https://api.sgroup.qq.com/v2/users/${encodeURIComponent(identity.openid)}/messages`, {
      method: 'POST',
      headers: { authorization: `QQBot ${token}`, 'content-type': 'application/json' },
      // 不带 msg_id → 主动消息。单聊额度 1000 条/天/用户、20 条/分钟。
      body: JSON.stringify({ content: text, msg_type: 0 }),
    })
    if (!response.ok) {
      const body = await response.text().catch(() => '')
      if (body.includes('40034100')) throw new Error(`今日主动消息额度已用尽（40034100）：${body.slice(0, 200)}`)
      throw new Error(`发送失败 HTTP ${response.status}: ${body.slice(0, 300)}`)
    }
    this.stats.text += 1
  }

  private async sendVoiceNow(audio: Uint8Array, fileName: string): Promise<void> {
    const identity = this.current()
    if (identity === undefined) throw new Error('没有可用的 QQ 发送身份')
    await this.throttle()
    const token = await this.accessToken(identity)
    const base = `https://api.sgroup.qq.com/v2/users/${encodeURIComponent(identity.openid)}`
    const upload = await fetch(`${base}/files`, {
      method: 'POST',
      headers: { authorization: `QQBot ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ file_type: 3, file_name: fileName, file_data: toBase64(audio), srv_send_msg: false }),
    })
    if (!upload.ok) {
      const body = await upload.text().catch(() => '')
      throw new Error(`语音上传失败 HTTP ${upload.status}: ${body.slice(0, 300)}`)
    }
    const uploaded = (await upload.json()) as { file_info?: unknown }
    if (typeof uploaded.file_info !== 'string' || uploaded.file_info === '') {
      throw new Error(`语音上传没有返回 file_info: ${JSON.stringify(uploaded).slice(0, 200)}`)
    }
    const sent = await fetch(`${base}/messages`, {
      method: 'POST',
      headers: { authorization: `QQBot ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ msg_type: 7, media: { file_info: uploaded.file_info }, msg_seq: 1 }),
    })
    if (!sent.ok) {
      const body = await sent.text().catch(() => '')
      throw new Error(`语音发送失败 HTTP ${sent.status}: ${body.slice(0, 300)}`)
    }
    this.stats.voice += 1
  }

  /** 串行入队；单条失败只记录，不打断后续。 */
  private enqueue(task: () => Promise<void>): Promise<void> {
    this.chain = this.chain.then(async () => {
      try {
        await task()
      } catch (error) {
        this.stats.failed += 1
        this.stats.lastError = errorText(error)
        warn(this.stats.lastError)
      }
      if (this.sendDelayMs > 0) await sleep(this.sendDelayMs)
    })
    return this.chain
  }

  sendText(parts: readonly string[]): Promise<void> {
    return this.enqueue(async () => {
      for (const part of parts) await this.sendTextNow(part)
    })
  }

  sendVoice(audio: Uint8Array, fileName: string): Promise<void> {
    return this.enqueue(async () => {
      await this.sendVoiceNow(audio, fileName)
    })
  }

  /** 同步发送（工具里要拿到真实结果，不走队列）。 */
  async sendVoiceNow_直接(audio: Uint8Array, fileName: string): Promise<void> {
    await this.sendVoiceNow(audio, fileName)
  }
}
