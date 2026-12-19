/** 插件配置：在 Plugins 页的插件详情里渲染成表单，保存进 profile 的 patch。 */

import Schema from '@deepseek-ai/schemastery'
import { isVolatile } from '@deepseek-ai/cosmokit'

import { DEFAULT_CONFIG } from './types.ts'
import type { AddonConfig } from './types.ts'

const { voice } = DEFAULT_CONFIG

/**
 * 读一个配置项：标了 `.volatile()` 的字段在运行时是 Cordis 的 Volatile 引用
 * （`{ get() }`），不是裸值——宿主靠它做热更新，所以不能一次性展开，每次读都取值。
 */
function read<T>(value: unknown, fallback: T): T {
  if (value === undefined) return fallback
  return (isVolatile(value) ? value.get() : value) as T
}

/**
 * 把宿主传进来的 Config 包成「随时可读」的视图。
 *
 * 每个字段都是 getter：volatile 字段每次访问都会 `get()` 到最新值，所以在设置页
 * 保存后不需要重启插件。非 volatile 字段原样返回。
 * @param raw 宿主注入的 Config（含 Volatile 引用）。
 * @returns 与 {@link AddonConfig} 同形、只读的配置视图。
 */
export function liveConfig(raw?: Partial<AddonConfig>): AddonConfig {
  const source = (raw ?? {}) as Record<string, unknown>
  const voiceSource = (source.voice ?? {}) as Record<string, unknown>
  return {
    get appId() { return read(source.appId, DEFAULT_CONFIG.appId) },
    get appSecret() { return read(source.appSecret, DEFAULT_CONFIG.appSecret) },
    get openid() { return read(source.openid, DEFAULT_CONFIG.openid) },
    get watch() { return read(source.watch, DEFAULT_CONFIG.watch) },
    get autoWatch() { return read(source.autoWatch, DEFAULT_CONFIG.autoWatch) },
    get autoWatchTtlMinutes() {
      return read(source.autoWatchTtlMinutes, DEFAULT_CONFIG.autoWatchTtlMinutes)
    },
    get maxChars() { return read(source.maxChars, DEFAULT_CONFIG.maxChars) },
    get sendDelayMs() { return read(source.sendDelayMs, DEFAULT_CONFIG.sendDelayMs) },
    get maxPerMinute() { return read(source.maxPerMinute, DEFAULT_CONFIG.maxPerMinute) },
    get exclude() { return read(source.exclude, DEFAULT_CONFIG.exclude) },
    get cwd() { return read(source.cwd, DEFAULT_CONFIG.cwd) },
    voice: {
      get enabled() { return read(voiceSource.enabled, DEFAULT_CONFIG.voice.enabled) },
      get voice() { return read(voiceSource.voice, DEFAULT_CONFIG.voice.voice) },
      get format() { return read(voiceSource.format, DEFAULT_CONFIG.voice.format) },
      get maxChars() { return read(voiceSource.maxChars, DEFAULT_CONFIG.voice.maxChars) },
    },
  }
}

/**
 * 与 {@link AddonConfig} 同形；字段顺序就是表单里的顺序。
 *
 * 可编辑字段标了 `.volatile()`：宿主只把 volatile 字段投影成页面可读写的命名空间
 * （`settings/settings/src/schema.ts` 的 `volatileForm`），并在改动后热更新运行时配置。
 * volatile 不能嵌套在 volatile 容器里，所以标的是叶子字段。
 * `appSecret` 是 `role('secret')`，宿主永不把它发给页面，因此保持非 volatile、由 profile 配置或官方插件提供。
 */
export const Config = Schema.object({
  cwd: Schema.string()
    .volatile()
    .default('')
    .description('新建会话的默认工作区。填绝对路径；留空则沿用官方 QQ 插件配置里的 cwd。'),
  voice: Schema.object({
    enabled: Schema.boolean()
      .volatile()
      .default(voice.enabled)
      .description('关闭后 voice_say 会直接报错，不再合成语音。'),
    voice: Schema.string()
      .volatile()
      .default(voice.voice)
      .description('偏好的语音音色：stella（海星，女声）或 tide（暗潮，男声）。留空用 provider 默认音色。'),
    format: Schema.union(['auto', 'wav', 'silk'] as const)
      .volatile()
      .default(voice.format)
      .description('auto：WAV 为主，超过 3.5MB 时转 SILK；wav / silk 为强制指定。'),
    maxChars: Schema.natural()
      .volatile()
      .min(1)
      .default(voice.maxChars)
      .description('单条语音的字数上限，超出后按句切成多条语音。'),
  })
    .default({ ...voice })
    .description('语音回复相关设置。'),
  autoWatch: Schema.boolean()
    .volatile()
    .default(DEFAULT_CONFIG.autoWatch)
    .description('通过工具投递或新建会话时，自动跟踪该会话并把它的回复转发到 QQ。'),
  autoWatchTtlMinutes: Schema.natural()
    .volatile()
    .default(DEFAULT_CONFIG.autoWatchTtlMinutes)
    .description('自动跟踪的空转上限（分钟）；0 表示永不超时。显式 add 的会话不受此限。'),
  maxChars: Schema.natural()
    .volatile()
    .min(1)
    .default(DEFAULT_CONFIG.maxChars)
    .description('单条文本消息的字数上限，超出后会在换行处切分。'),
  maxPerMinute: Schema.natural()
    .volatile()
    .min(1)
    .default(DEFAULT_CONFIG.maxPerMinute)
    .description('每分钟最多发送多少条消息（单聊主动消息上限是 20 条/分钟）。'),
  sendDelayMs: Schema.natural()
    .volatile()
    .default(DEFAULT_CONFIG.sendDelayMs)
    .description('相邻两条消息之间的间隔（毫秒）。'),
  watch: Schema.array(Schema.string())
    .volatile()
    .default([...DEFAULT_CONFIG.watch])
    .description('启动时就跟踪的会话 id 列表；填 * 表示跟踪全部会话。'),
  exclude: Schema.array(Schema.string())
    .volatile()
    .default([...DEFAULT_CONFIG.exclude])
    .description('永不转发的会话 id 列表。'),
  appId: Schema.string()
    .volatile()
    .default('')
    .description('留空则从官方 QQ 插件配置自动发现。'),
  appSecret: Schema.string()
    .role('secret')
    .default('')
    .description('留空则从官方 QQ 插件配置自动发现。'),
  openid: Schema.string()
    .volatile()
    .default('')
    .description('留空则从官方 QQ 插件配置自动发现。'),
})
