/**
 * qqbot-addons — 复用官方 QQ 机器人插件身份，给 DSH 补三件事：
 * 1. 会话桥接：把其它会话的回复转发到 QQ，或由模型主动投递任务；
 * 2. 新建会话：工作目录默认沿用官方插件配置；
 * 3. 语音回复：调用 read-aloud 的 TTS 合成，再以 QQ 语音消息发出去。
 */

import { Bridge } from './src/bridge.ts'
import { Config, liveConfig } from './src/config.ts'
import { discoverIdentity, info, QQClient, readPatchCredentials, readPrefs } from './src/qq.ts'
import { DEFAULT_CONFIG } from './src/types.ts'
import type { AddonConfig, PluginContext, ToolDefinition } from './src/types.ts'

export const name = 'qqbot-addons'

/** 官方写法：模块级声明依赖，宿主在 apply 之前会把 tools 服务准备好。 */
export const inject = ['tools']

/** 构建标记：状态输出里能看到，用来确认宿主有没有加载到新代码。 */
export const BUILD_TAG = '0.5.0-config'

/** Plugins 页里的配置表单由宿主按这个 schema 渲染，保存后写回 profile 的 patch。 */
export { Config }

export { DEFAULT_CONFIG }
export type { AddonConfig }

export function apply(ctx: PluginContext, rawConfig?: Partial<AddonConfig>): void {
  // 宿主传进来的是 Config 解析结果，volatile 字段是 Volatile 引用，不能直接展开。
  const config: AddonConfig = liveConfig(rawConfig)
  let prefs = readPrefs()
  const patch = readPatchCredentials()
  const identity = discoverIdentity(config, prefs, patch)
  const client = new QQClient(config, () => {
    prefs = readPrefs()
    return discoverIdentity(config, prefs, patch)
  })
  const bridge = new Bridge(ctx, config, client)
  bridge.useBuildTag(BUILD_TAG)
  // 工作区注册表用 inject 注入更稳：有些宿主把服务放在别的 fiber 作用域里，ctx.get 取不到。
  ctx.inject(['workspaceRegistry'], (scope) => {
    if (scope.workspaceRegistry !== undefined) bridge.useWorkspaceRegistry(scope.workspaceRegistry)
  })
  bridge.start()
  ctx.effect?.(() => () => bridge.dispose())

  const textOutput = {
    schema: { type: 'string' },
    render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value ?? '') }],
  }

  {
    const tool = (definition: ToolDefinition): void => {
      ctx.tools.register(definition)
    }

    tool({
      name: 'bridge_send',
      host: 'independent',
      description:
        'Send a user message into another existing DSH session on the user\'s behalf, so that session runs a turn. By default the message steers: it is inserted at the next step boundary of a running turn without waiting for that turn to finish, and starts a turn when the session is idle. Pass notify: true to append this session\'s id, so that session can reply back to you with bridge_send.',
      parameters: {
        type: 'object',
        properties: {
          sessionId: {
            type: 'string',
            description: 'Target session id, with the session- prefix, e.g. session-01234567-89ab-cdef-0123-456789abcdef.',
          },
          text: { type: 'string', description: 'The user message to deliver into that session.' },
          mode: {
            type: 'string',
            enum: ['queue', 'steer'],
            description: 'steer (default) inserts at the next step boundary without waiting for the running turn to finish; queue waits for the running turn to finish.',
          },
          notify: {
            type: 'boolean',
            description: 'Append this agent\'s session id as a reply address, so the target can report back with bridge_send. Default false.',
          },
        },
        required: ['sessionId', 'text'],
        additionalProperties: false,
      },
      output: textOutput,
      execute: async (args, exec) => {
        const sessionId = String(args.sessionId ?? '').trim()
        const text = String(args.text ?? '')
        if (sessionId === '' || text.trim() === '') return '失败：sessionId 与 text 都不能为空。'
        return bridge.sendToSession(sessionId, text, args.mode === 'queue' ? 'queue' : 'steer', exec?.signal,
          args.notify === true, typeof exec?.agent?.id === 'string' ? exec.agent.id : undefined)
      },
    })

    tool({
      name: 'bridge_control',
      host: 'independent',
      description: 'Inspect or change which sessions this bridge forwards to QQ, and report the QQ sender status.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['add', 'remove', 'list', 'status', 'test', 'watch-all'],
            description: 'add/remove need sessionId; watch-all watches every session; list/status/test need none.',
          },
          sessionId: { type: 'string', description: 'Target session id for add/remove.' },
        },
        required: ['action'],
        additionalProperties: false,
      },
      output: textOutput,
      execute: async (args) => {
        const action = String(args.action ?? '')
        const sessionId = String(args.sessionId ?? '').trim()
        if (action === 'add') {
          if (sessionId === '') return '失败：add 需要 sessionId。'
          bridge.track(sessionId, true)
          return `已固定跟踪 ${sessionId}（不会自动超时）。\n\n${bridge.statusText()}`
        }
        if (action === 'remove') {
          if (sessionId === '') return '失败：remove 需要 sessionId。'
          const removed = bridge.untrack(sessionId)
          return `${removed ? '已取消跟踪' : '本就不在跟踪列表'} ${sessionId}。\n\n${bridge.statusText()}`
        }
        if (action === 'test') {
          if (!client.ready) return '发送身份不可用：没读到官方 QQ 插件的 appId/appSecret/openid。'
          await client.sendText([`[qqbot-addons] 测试消息 ${new Date().toISOString()}`])
          return client.stats.failed > 0 ? `发送失败：${client.stats.lastError ?? '未知错误'}` : '测试消息已发送，去看 QQ。'
        }
        if (action === 'watch-all') {
          const on = bridge.toggleWatchAll()
          return on ? '已切换为：除 QQ 自身会话外，所有会话的回复都转发到 QQ。' : '已关闭全量转发，只转发显式跟踪的会话。'
        }
        return bridge.statusText()
      },
    })

    tool({
      name: 'session_create',
      host: 'independent',
      description:
        'Create a new DSH session (optionally in a given working directory, default: the working directory configured in the official QQ bot plugin), then start it with an optional first task. The session is watched, so its replies are forwarded to the user\'s QQ.',
      parameters: {
        type: 'object',
        properties: {
          cwd: {
            type: 'string',
            description: 'Absolute working directory for the new session. Omit to use the official QQ plugin\'s configured cwd.',
          },
          text: {
            type: 'string',
            description: 'Optional first message / task to send into the new session so it starts working immediately.',
          },
        },
        additionalProperties: false,
      },
      output: textOutput,
      execute: async (args, exec) => {
        const cwd = typeof args.cwd === 'string' ? args.cwd : undefined
        let created
        try {
          created = await bridge.createSession(cwd)
        } catch (error) {
          return `新建会话失败：${error instanceof Error ? error.message : String(error)}`
        }
        const lines = [
          `已新建会话 ${created.sessionId}`,
          `工作目录: ${created.cwd}`,
          created.workspaceId === undefined
            ? `注意：没有挂到工作区（GUI 里可能显示在未分组）${created.workspaceNote === undefined ? '' : `：${created.workspaceNote}`}`
            : `工作区: ${created.workspaceId}`,
        ]
        const text = typeof args.text === 'string' ? args.text.trim() : ''
        if (text !== '') {
          lines.push('', await bridge.sendToSession(created.sessionId, text, 'steer', exec?.signal, true,
            typeof exec?.agent?.id === 'string' ? exec.agent.id : undefined))
        }
        else lines.push('', '它的回复会转发到 QQ。要给它派任务，用 bridge_send。')
        return lines.join('\n')
      },
    })

    tool({
      name: 'voice_list',
      host: 'independent',
      description:
        'List the speech-synthesis providers and the voice ids they offer, plus which one is currently selected. Use it before voice_say when the user asks for a specific voice.',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      output: textOutput,
      execute: async () => bridge.voiceListText(),
    })

    tool({
      name: 'voice_say',
      host: 'independent',
      description:
        'Speak a text aloud in QQ: synthesize it with the host read-aloud TTS service and send the audio to the user\'s QQ as a voice message. Use only when the user asked for a voice reply.',
      parameters: {
        type: 'object',
        properties: {
          text: {
            type: 'string',
            description: 'Text to speak, read verbatim. Long text is split by sentence into several voice messages (about 300 characters each).',
          },
          voice: {
            type: 'string',
            description: 'Optional voice id from the TTS provider; omit to use the configured/default voice.',
          },
        },
        required: ['text'],
        additionalProperties: false,
      },
      output: textOutput,
      execute: async (args, exec) => {
        const text = String(args.text ?? '')
        if (text.trim() === '') return '失败：text 不能为空。'
        const voice = typeof args.voice === 'string' && args.voice !== '' ? args.voice : undefined
        return bridge.say(text, voice, exec?.signal)
      },
    })

    info(
      `工具已注册；身份${identity === undefined ? '不可用' : ` = ${identity.appId} → ${identity.openid}`}，`
        + `跟踪 ${bridge.isWatchAll ? '全部会话' : '显式列表'}，新建会话 cwd = ${bridge.defaultCwd()}`,
    )
  }
}
