/** 宿主与 QQ 侧共享的类型定义（不依赖 @deepseek-ai/* 的类型包）。 */

// ── 宿主插件上下文 ──

export interface SessionLike {
  header: { id: string; title?: string }
}

export interface RawSessionEvent {
  type: string
  seq?: number
  data?: {
    message?: { content?: unknown }
    reason?: { kind?: string; type?: string; message?: string }
  }
}

export interface SessionPromptRequest {
  requestId: string
  sessionId: string
  mode: 'queue' | 'steer'
  content: readonly { type: 'text'; text: string }[]
}

export interface SessionControllerLike {
  prompt(request: SessionPromptRequest, signal?: AbortSignal): Promise<{ accepted?: boolean }>
}

/** `ctx.agents` 的最小结构面：建会话 + 复用 live agent。 */
export interface AgentsLike {
  get?(sessionId: unknown): unknown
  create(options: {
    sessionId: unknown
    meta?: { cwd?: string; agentPreset?: string }
    agentOptions?: { provider?: string; model?: string; reasoningEffort?: unknown }
    setup?: unknown
  }): Promise<{ agent?: { session?: { id?: string } }; session?: { id?: string } }>
}

/** `ctx.workspaceRegistry` 的最小结构面。 */
export interface WorkspaceRegistryLike {
  resolveByPath?(path: string): Promise<{ id: string; path: string; attachSession(sessionId: unknown): Promise<void> } | undefined>
  create?(path: string): Promise<{ id: string; path: string; attachSession(sessionId: unknown): Promise<void> }>
}

export interface ToolSchema {
  type: 'object'
  properties: Record<
    string,
    { type?: string; description?: string; enum?: readonly string[]; items?: { type?: string } }
  >
  required?: readonly string[]
  additionalProperties?: boolean
}

export interface ToolDefinition {
  name: string
  host?: string
  description: string
  parameters: ToolSchema
  output?: { schema?: unknown; render?: (args: unknown, value: unknown) => unknown }
  execute: (args: Record<string, unknown>, exec: {
    signal?: AbortSignal
    /** Agent running this call; its id is the caller's session id. */
    agent?: { id?: string }
  }) => Promise<unknown>
}

export interface ToolServiceLike {
  register(tool: ToolDefinition): unknown
  /** 只用于诊断：查询服务当前持有的工具。 */
  getAll?(scope?: unknown): ReadonlyArray<{ name: string }>
  get?(name: string, scope?: unknown): unknown
  execute?(call: {
    callId?: string
    name: string
    arguments: Record<string, unknown>
    agent?: unknown
    signal?: AbortSignal
  }): Promise<{ isError?: boolean; error?: { message?: string }; content?: unknown }>
}

/** 宿主语音合成服务（@deepseek-ai/dsh-text-to-speech）。 */
export interface SynthesisSpec {
  readonly text: string
  readonly voice: string
  readonly provider: {
    readonly info: {
      readonly id: unknown
      readonly name: string
      readonly audio: { readonly encoding: 'pcm-s16le'; readonly sampleRate: number }
      readonly maxCharacters: number
      readonly voices: readonly string[]
    }
  }
}

export interface TextToSpeechLike {
  resolve(request: { text: string; voice?: string }): SynthesisSpec
  synthesize(spec: SynthesisSpec, signal: AbortSignal): AsyncIterable<Uint8Array>
  snapshot?(): {
    selected: unknown
    providers: readonly {
      id: unknown
      name: string
      voice?: string
      voices?: readonly string[]
      availability: { phase: string; reason?: string; message?: string }
    }[]
  }
}

export interface HostScope {
  tools: ToolServiceLike
  workspaceRegistry?: WorkspaceRegistryLike
  [key: string]: unknown
}

export interface PluginContext {
  /** 模块级 `inject` 声明后由宿主直接注入的服务。 */
  tools: ToolServiceLike
  on(name: string, listener: (...args: never[]) => void, options?: { global?: boolean }): unknown
  inject(deps: string[], callback: (scope: HostScope) => void): unknown
  get(name: string): unknown
  effect?(callback: () => (() => void) | void): unknown
}

// ── 配置 ──

export interface VoiceConfig {
  enabled: boolean
  /** 留空 = 用宿主 TTS 的默认音色。 */
  voice: string
  /**
   * 语音编码：`auto`（默认，WAV 为主，超过 3.5MB 才转 SILK）、`wav`、`silk`。
   * WAV 是官方 SDK 认的原生格式，实测可直接播放；SILK 体积小得多，适合长文本。
   */
  format: 'auto' | 'wav' | 'silk'
  /** 单条语音的字数上限；超了就按句子切成多条发，避免几分钟长的语音条。 */
  maxChars: number
}

export interface AddonConfig {
  /** 留空 = 从官方 QQ 插件配置自动发现。 */
  appId: string
  appSecret: string
  /** 留空 = 从官方 QQ 插件的会话映射自动发现。 */
  openid: string
  /** 启动时即跟踪的会话 id；'*' 表示除排除项以外的全部会话。 */
  watch: string[]
  autoWatch: boolean
  /** 自动跟踪的空转上限（分钟）；0 = 永不超时。显式 add 的不受此限。 */
  autoWatchTtlMinutes: number
  maxChars: number
  sendDelayMs: number
  maxPerMinute: number
  exclude: string[]
  /** 新建会话的默认工作目录；留空 = 官方 QQ 插件配置里的 cwd。 */
  cwd: string
  voice: VoiceConfig
}

export const DEFAULT_CONFIG: AddonConfig = {
  appId: '',
  appSecret: '',
  openid: '',
  watch: [],
  autoWatch: true,
  autoWatchTtlMinutes: 10,
  maxChars: 900,
  sendDelayMs: 400,
  maxPerMinute: 18,
  exclude: [],
  cwd: '',
  voice: { enabled: true, voice: '', format: 'auto', maxChars: 300 },
}
