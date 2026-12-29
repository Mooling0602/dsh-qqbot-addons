/** 会话桥接：订阅会话事件转发到 QQ，并提供建会话 / 语音回复的能力。 */

import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { isAbsolute, resolve as resolvePath } from 'node:path'

import { errorText, info, pcmToWav, readPatchCredentials, readPrefs, warn } from './qq.ts'
import type { QQClient } from './qq.ts'
import { synthesizeVoice, ttsStatus } from './tts.ts'
import type {
  AddonConfig,
  AgentsLike,
  PluginContext,
  RawSessionEvent,
  SessionControllerLike,
  SessionLike,
  TextToSpeechLike,
  WorkspaceRegistryLike,
} from './types.ts'

/** 从消息内容里取纯文本块。 */
export function extractText(content: unknown): string {
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue
    const candidate = block as { type?: unknown; text?: unknown }
    if (candidate.type !== 'text' || typeof candidate.text !== 'string') continue
    if (candidate.text.trim() === '') continue
    parts.push(candidate.text)
  }
  return parts.join('\n').trim()
}

/** 按句子切分长文本，给语音用：优先句号/问号/叹号/分号，其次逗号，再不行硬切。 */
export function splitForVoice(text: string, maxChars: number): string[] {
  const trimmed = text.trim()
  if (maxChars <= 0 || trimmed.length <= maxChars) return trimmed === '' ? [] : [trimmed]
  const sentences = trimmed.split(/(?<=[。！？!?；;\n])/).map((part) => part.trim()).filter((part) => part !== '')
  const chunks: string[] = []
  let current = ''
  const flush = (): void => {
    if (current.trim() !== '') chunks.push(current.trim())
    current = ''
  }
  for (const sentence of sentences) {
    if (sentence.length > maxChars) {
      flush()
      for (let index = 0; index < sentence.length; index += maxChars) {
        chunks.push(sentence.slice(index, index + maxChars))
      }
      continue
    }
    if ((current + sentence).length > maxChars) flush()
    current += sentence
  }
  flush()
  return chunks
}

/** 按 maxChars 切片，尽量落在换行处。 */
export function chunk(text: string, maxChars: number): string[] {
  if (maxChars <= 0) return [text]
  const chunks: string[] = []
  let rest = text
  while (rest.length > maxChars) {
    let cut = rest.lastIndexOf('\n', maxChars)
    if (cut < maxChars * 0.4) cut = maxChars
    chunks.push(rest.slice(0, cut).trimEnd())
    rest = rest.slice(cut).trimStart()
  }
  if (rest !== '') chunks.push(rest)
  return chunks
}

/** 已知音色的中文名，抄自宿主 read-aloud 的本地化表（`voice.<id>`）。 */
const VOICE_NOTES: Record<string, string> = {
  stella: '海星，女声',
  tide: '暗潮，男声',
}

export interface CreateSessionResult {
  sessionId: string
  cwd: string
  workspaceId?: string
  /** 挂工作区失败时的原因，便于排查（成功时为 undefined）。 */
  workspaceNote?: string
}

interface DefaultModelSelection {
  provider?: string
  model?: string
  reasoningEffort?: unknown
}

interface AgentDefaultModelLike {
  currentSelection(): DefaultModelSelection | undefined
}

export class Bridge {
  private readonly ctx: PluginContext
  private readonly config: AddonConfig
  private readonly client: QQClient
  private watchAll: boolean
  private readonly watched: Set<string>
  /** 配置里写死的和 bridge_control add 的，不参与空转清理。 */
  private readonly pinned: Set<string>
  private readonly excluded: Set<string>
  /** sessionId → 已转发到的最大 seq，避免事件重放重复推送。 */
  private readonly lastSeq = new Map<string, number>()
  /** sessionId → 最近一次看到事件的时间戳（空转清理用）。 */
  private readonly lastSeen = new Map<string, number>()
  /** 正在跑回合的会话，只用于状态展示。 */
  private readonly busy = new Set<string>()
  private stopSweeper?: () => void
  private injectedRegistry?: WorkspaceRegistryLike
  private buildTag = ''

  constructor(ctx: PluginContext, config: AddonConfig, client: QQClient) {
    this.ctx = ctx
    this.config = config
    this.client = client
    const initial = Array.isArray(config.watch) ? config.watch : []
    this.watchAll = initial.includes('*')
    const watched = initial.filter((id) => id !== '*')
    this.watched = new Set(watched)
    this.pinned = new Set(watched)
    this.excluded = new Set(Array.isArray(config.exclude) ? config.exclude : [])
  }

  get boundSessions(): Set<string> {
    return readPrefs().boundSessions
  }

  private shouldForward(sessionId: string | undefined): boolean {
    if (sessionId === undefined || sessionId === '') return false
    if (this.excluded.has(sessionId)) return false
    // 官方插件路由到这里的会话：再推回 QQ 就是自己跟自己聊天。
    if (this.boundSessions.has(sessionId)) return false
    return this.watchAll || this.watched.has(sessionId)
  }

  private label(sessionId: string, title?: string): string {
    if (title !== undefined && title.trim() !== '') return `【${title.trim()}】`
    return `【会话 ${sessionId.replace(/^session-/, '').slice(0, 8)}】`
  }

  forward(sessionId: string, title: string | undefined, seq: number | undefined, text: string): void {
    if (typeof seq === 'number') {
      const previous = this.lastSeq.get(sessionId)
      if (previous !== undefined && seq <= previous) return
      this.lastSeq.set(sessionId, seq)
    }
    void this.client.sendText(chunk(`${this.label(sessionId, title)}\n${text}`, this.config.maxChars))
  }

  track(sessionId: string, pin: boolean): void {
    this.watched.add(sessionId)
    if (pin) this.pinned.add(sessionId)
    this.lastSeen.set(sessionId, Date.now())
  }

  untrack(sessionId: string): boolean {
    const removed = this.watched.delete(sessionId)
    this.pinned.delete(sessionId)
    this.lastSeen.delete(sessionId)
    this.lastSeq.delete(sessionId)
    return removed
  }

  toggleWatchAll(): boolean {
    this.watchAll = !this.watchAll
    return this.watchAll
  }

  get isWatchAll(): boolean {
    return this.watchAll
  }

  /** 订阅 durable 会话事件并启动空转清理。 */
  start(): void {
    const onSessionEvent = (session: SessionLike, raw: RawSessionEvent): void => {
      try {
        const sessionId = session?.header?.id
        if (!this.shouldForward(sessionId)) return
        const id = sessionId as string
        const title = session?.header?.title
        this.lastSeen.set(id, Date.now())
        if (raw?.type === 'turn/start') {
          this.busy.add(id)
          return
        }
        if (raw?.type === 'turn/end') this.busy.delete(id)
        if (raw?.type === 'assistant/message') {
          const text = extractText(raw.data?.message?.content)
          if (text === '') return
          this.forward(id, title, raw.seq, text)
          return
        }
        if (raw?.type === 'turn/end') {
          const reason = raw.data?.reason
          const kind = reason?.kind ?? reason?.type
          if (kind === 'error') this.forward(id, title, raw.seq, `⚠️ 回合异常结束：${reason?.message ?? kind}`)
        }
      } catch (error) {
        warn(`事件处理失败: ${errorText(error)}`)
      }
    }
    this.ctx.on('session/event', onSessionEvent as (...args: never[]) => void, { global: true })

    const sweeper = (): (() => void) => {
      if (this.config.autoWatchTtlMinutes <= 0) return () => {}
      const timer = setInterval(() => this.sweep(), 60_000)
      // 不阻止进程退出（测试与宿主关闭都受影响）。
      ;(timer as { unref?: () => void } | undefined)?.unref?.()
      return () => {
        clearInterval(timer)
      }
    }
    if (typeof this.ctx.effect === 'function') this.ctx.effect(sweeper)
    else this.stopSweeper = sweeper()
  }

  /** 自动跟踪的会话久无动静就放手，避免以后在 GUI 里随手聊两句也弹到 QQ。 */
  private sweep(): void {
    if (this.config.autoWatchTtlMinutes <= 0) return
    const cutoff = Date.now() - this.config.autoWatchTtlMinutes * 60_000
    for (const id of [...this.watched]) {
      if (this.pinned.has(id)) continue
      const seenAt = this.lastSeen.get(id)
      if (seenAt === undefined || seenAt > cutoff) continue
      this.watched.delete(id)
      this.lastSeen.delete(id)
      this.lastSeq.delete(id)
      this.busy.delete(id)
      info(`自动取消跟踪 ${id}（${this.config.autoWatchTtlMinutes} 分钟无活动）`)
    }
  }

  dispose(): void {
    this.stopSweeper?.()
  }

  // ── 代发 ──

  /**
   * Deliver a user message. `notify` appends the caller's session id so the target can reply
   * back to the agent that sent it; QQ forwarding is unaffected. Default mode is `steer`:
   * an idle session starts a turn, a busy session takes the message at its next step boundary
   * instead of waiting for the whole turn to finish. `queue` waits for the current turn to end.
   */
  async sendToSession(sessionId: string, text: string, mode: 'queue' | 'steer' = 'steer',
    signal?: AbortSignal, notify = false, caller?: string): Promise<string> {
    const controller = this.ctx.get('sessionController') as SessionControllerLike | undefined
    if (controller === undefined) return '失败：宿主没有 sessionController 服务，无法代发。'
    const body = notify && caller !== undefined && caller !== ''
      ? `${text}\n\n---\n回信地址：我是 ${caller}，用 bridge_send({ sessionId: "${caller}", text: "…" }) 回我。`
      : text
    try {
      const result = await controller.prompt(
        { requestId: `bridge-${randomUUID()}`, sessionId, mode, content: [{ type: 'text', text: body }] },
        signal,
      )
      if (this.config.autoWatch) this.track(sessionId, false)
      const ttl = this.config.autoWatchTtlMinutes > 0 && !this.pinned.has(sessionId)
        ? `（${String(this.config.autoWatchTtlMinutes)} 分钟无动静会自动取消跟踪）`
        : '（已固定跟踪）'
      const watching = this.watchAll || this.watched.has(sessionId)
        ? `它的回复会转发到 QQ${ttl}。`
        : '注意：该会话未被跟踪，回复不会转发。'
      const replyLine = notify && caller !== undefined && caller !== ''
        ? `已附上回信地址 ${caller}。`
        : ''
      return `已投递到 ${sessionId}（mode=${mode}，accepted=${String(result?.accepted ?? true)}）。${watching}${replyLine}`
    } catch (error) {
      const code = (error as { code?: unknown })?.code
      return `投递失败 [${String(code ?? 'unknown')}]: ${errorText(error)}`
    }
  }

  // ── 建会话 ──

  /** 新建会话的默认工作目录：插件配置 > 官方 QQ 插件 cwd > 宿主家目录。 */
  defaultCwd(): string {
    if (this.config.cwd !== '') return resolvePath(this.config.cwd)
    const patch = readPatchCredentials()
    if (patch !== undefined && patch.cwd !== '') return resolvePath(patch.cwd)
    return process.cwd()
  }

  async createSession(rawCwd?: string): Promise<CreateSessionResult> {
    const cwd = rawCwd !== undefined && rawCwd.trim() !== '' ? resolvePath(rawCwd.trim()) : this.defaultCwd()
    if (!isAbsolute(cwd)) throw new Error(`工作目录必须是绝对路径：${cwd}`)
    if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new Error(`工作目录不存在或不是目录：${cwd}`)

    const agents = this.ctx.get('agents') as AgentsLike | undefined
    if (agents === undefined || typeof agents.create !== 'function') {
      throw new Error('宿主没有 agents 服务，无法新建会话')
    }
    const sessionId = `session-${randomUUID()}`
    const agentOptions = this.officialAgentOptions()
    await agents.create({
      sessionId,
      meta: { cwd },
      ...(agentOptions !== undefined ? { agentOptions } : {}),
    })

    let workspaceId: string | undefined
    let workspaceNote: string | undefined
    try {
      const registry = this.workspaceRegistry()
      // resolveByPath 是异步的（docs/subsystems/workspace.md），同步取会拿到 Promise。
      let workspace = await registry?.resolveByPath?.(cwd)
      if (workspace === undefined && registry?.create !== undefined) workspace = await registry.create(cwd)
      if (workspace !== undefined) {
        await workspace.attachSession(sessionId)
        workspaceId = workspace.id
      } else {
        workspaceNote = registry === undefined
          ? 'ctx.workspaceRegistry 不可见'
          : '工作区既不在注册表里，也没法创建'
      }
    } catch (error) {
      workspaceNote = `挂载失败：${errorText(error)}`
    }
    if (workspaceNote !== undefined) warn(`会话 ${sessionId} 没挂到工作区（${workspaceNote}）`)

    if (this.config.autoWatch) this.track(sessionId, false)
    info(`已新建会话 ${sessionId}（cwd=${cwd}）`)
    return { sessionId, cwd, ...(workspaceId !== undefined ? { workspaceId } : {}), ...(workspaceNote !== undefined ? { workspaceNote } : {}) }
  }

  /** 用于自检：状态里带上构建标记，能看出宿主有没有加载到新代码。 */
  useBuildTag(tag: string): void {
    this.buildTag = tag
  }

  /** `ctx.inject` 拿到的注册表优先（服务若在别的 fiber 作用域里，ctx.get 会取不到）。 */
  useWorkspaceRegistry(service: WorkspaceRegistryLike): void {
    this.injectedRegistry = service
  }

  /** 工作区注册表；不同宿主版本对服务可见性的处理不一，尽量多试几个入口。 */
  private workspaceRegistry(): WorkspaceRegistryLike | undefined {
    if (this.injectedRegistry !== undefined) return this.injectedRegistry
    for (const name of ['workspaceRegistry', 'workspaces']) {
      try {
        const service = this.ctx.get(name) as WorkspaceRegistryLike | undefined
        if (service !== undefined) return service
      } catch {
        // 继续试下一个名字
      }
    }
    return undefined
  }

  /** 官方默认模型选择，尽量让新会话的默认模型和 GUI 一致。 */
  private officialAgentOptions(): { provider?: string; model?: string; reasoningEffort?: unknown } | undefined {
    const service = this.ctx.get('agentDefaultModel') as AgentDefaultModelLike | undefined
    if (service === undefined || typeof service.currentSelection !== 'function') return undefined
    try {
      const selection = service.currentSelection()
      if (selection?.provider === undefined || selection?.model === undefined) return undefined
      return {
        provider: selection.provider,
        model: selection.model,
        ...(selection.reasoningEffort !== undefined ? { reasoningEffort: selection.reasoningEffort } : {}),
      }
    } catch {
      return undefined
    }
  }

  // ── 语音 ──

  async say(text: string, voice?: string, signal?: AbortSignal): Promise<string> {
    if (!this.config.voice.enabled) return '失败：语音回复在配置里被关掉了（voice.enabled: false）。'
    if (!this.client.ready) return '失败：没有可用的 QQ 发送身份，读不到 appId/appSecret/openid。'
    const tts = this.ctx.get('textToSpeech') as TextToSpeechLike | undefined
    const effectiveVoice = voice !== undefined && voice !== '' ? voice : this.config.voice.voice
    const parts = splitForVoice(text, this.config.voice.maxChars)
    if (parts.length === 0) return '失败：要朗读的文字为空。'
    const sent: string[] = []
    try {
      for (const part of parts) {
        const audio = await synthesizeVoice(
          tts,
          part,
          effectiveVoice,
          signal,
          120_000,
          this.config.voice.format === 'silk',
        )
        await this.client.sendVoiceNow_直接(audio.bytes, audio.fileName)
        sent.push(`${String(audio.characters)} 字/${audio.format}/${String(Math.round(audio.bytes.byteLength / 1024))}KB`)
      }
    } catch (error) {
      const done = sent.length === 0 ? '' : `（已发出 ${String(sent.length)} 条：${sent.join('、')}）`
      return `语音发送失败${done}：${errorText(error)}${effectiveVoice !== '' ? this.voiceHint() : ''}`
    }
    const total = parts.reduce((sum, part) => sum + part.length, 0)
    return sent.length === 1
      ? `语音已发送到 QQ（${sent[0] ?? ''}，共 ${String(total)} 字）。`
      : `已按句切成 ${String(sent.length)} 条语音发到 QQ（共 ${String(total)} 字）：${sent.join('、')}。`
  }

  /** 可用的 TTS provider 与音色，供模型挑 voice 用。 */
  voiceListText(): string {
    const tts = this.ctx.get('textToSpeech') as TextToSpeechLike | undefined
    if (tts === undefined || typeof tts.snapshot !== 'function') {
      return '语音合成服务不可用（read-aloud bundle 未加载或没有 textToSpeech 服务）'
    }
    let snapshot
    try {
      snapshot = tts.snapshot()
    } catch (error) {
      return `读取语音合成状态失败：${errorText(error)}`
    }
    if (snapshot.providers.length === 0) return `没有任何语音合成 provider（selected=${String(snapshot.selected)}）`
    const lines = [`当前选中的 provider: ${String(snapshot.selected)}`, '']
    for (const provider of snapshot.providers) {
      const availability = provider.availability
      const state = availability.phase === 'ready'
        ? '可用'
        : availability.phase === 'unavailable'
          ? `不可用（${availability.reason ?? '未知'}）`
          : `配置有误（${availability.message ?? '未知'}）`
      const chosen = provider.voice !== undefined && provider.voice !== '' ? provider.voice : '（provider 默认）'
      lines.push(`${provider.name}（${String(provider.id)}）— ${state}`)
      lines.push(`  当前音色: ${chosen}`)
      const voices = provider.voices ?? []
      lines.push(voices.length === 0
        ? '  音色: provider 没有公开音色列表，留空用默认'
        : `  可选音色（${String(voices.length)}）: ${voices.map((id) => (VOICE_NOTES[id] === undefined ? id : `${id}（${VOICE_NOTES[id]}）`)).join('、')}`)
      lines.push('')
    }
    lines.push(`插件当前配置音色: ${this.config.voice.voice !== '' ? this.config.voice.voice : '（留空 = provider 默认）'}`)
    lines.push('用法: voice_say({ text: "…", voice: "某个音色id" })；voice 省略就用上面那个当前音色。')
    return lines.join('\n')
  }

  /** 出错时把可用音色一起报出来，省得靠猜。 */
  private voiceHint(): string {
    const tts = this.ctx.get('textToSpeech') as TextToSpeechLike | undefined
    try {
      const snapshot = tts?.snapshot?.()
      const voices = snapshot?.providers.flatMap((provider) => provider.voices ?? []) ?? []
      return voices.length === 0 ? '' : ` 可用音色：${voices.join('、')}`
    } catch {
      return ''
    }
  }

  // ── 状态 ──

  statusText(): string {
    const current = this.client.current()
    const tts = this.ctx.get('textToSpeech') as TextToSpeechLike | undefined
    const lines: string[] = [
      `发送身份: ${current === undefined ? '不可用' : `appId ${current.appId} → ${current.openid}`}`,
    ]
    if (current !== undefined) lines.push(`凭据来源: ${current.source}`)
    lines.push(`已发 文本 ${String(this.client.stats.text)} 条 / 语音 ${String(this.client.stats.voice)} 条 / 失败 ${String(this.client.stats.failed)} 条`)
    if (this.client.stats.lastError !== undefined) lines.push(`最后错误: ${this.client.stats.lastError}`)
    lines.push(`跟踪: ${this.watchAll ? '全部会话' : `${String(this.watched.size)} 条`}`)
    for (const id of this.watched) {
      const seenAt = this.lastSeen.get(id)
      const idle = seenAt === undefined ? '刚加入' : `${String(Math.round((Date.now() - seenAt) / 60_000))} 分钟前有动静`
      const flags = [
        this.pinned.has(id) ? '固定' : this.config.autoWatchTtlMinutes > 0 ? `空转 ${String(this.config.autoWatchTtlMinutes)} 分钟自动取消` : '不超时',
        this.busy.has(id) ? '运行中' : idle,
      ].join('，')
      lines.push(`  - ${id}（${flags}）`)
    }
    lines.push(`官方 QQ 插件已绑定（不回环）: ${[...this.boundSessions].join(', ') || '无'}`)
    lines.push(`语音: ${this.config.voice.enabled ? `开启（音色 ${this.config.voice.voice !== '' ? this.config.voice.voice : '默认'}）` : '关闭'}`)
    lines.push(`TTS: ${ttsStatus(tts)}`)
    if (this.buildTag !== '') lines.push(`构建: ${this.buildTag}`)
    lines.push(`单条上限 ${String(this.config.maxChars)} 字，限速 ${String(this.config.maxPerMinute)} 条/分钟，新建会话 cwd: ${this.defaultCwd()}`)
    return lines.join('\n')
  }
}
