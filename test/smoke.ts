/**
 * 离线冒烟测试：假 ctx + 假 fetch，不真的发 QQ、不需要宿主机。
 * 运行：node test/smoke.ts
 */

import { createVolatile, updateVolatile } from '@deepseek-ai/cosmokit'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { splitForVoice } from '../src/bridge.ts'
import { liveConfig } from '../src/config.ts'
import { DEFAULT_CONFIG } from '../src/types.ts'
import { apply } from '../index.ts'

const sent: { content: string; msgType: number }[] = []
const calls: string[] = []
const uploads: { fileType: number; fileName: string; data: string }[] = []
const agentCreates: { sessionId: string; meta: { cwd?: string } }[] = []
const attached: string[] = []

globalThis.fetch = async (url, init) => {
  calls.push(url)
  if (url.includes('getAppAccessToken')) {
    return {
      ok: true,
      status: 200,
      json: async () => ({ access_token: 'fake-token', expires_in: 7200 }),
      text: async () => '',
    }
  }
  const parsed = JSON.parse(init?.body ?? '{}') as {
    content?: string
    msg_type?: number
    file_type?: number
    file_name?: string
    file_data?: string
  }
  if (url.endsWith('/files')) {
    uploads.push({ fileType: parsed.file_type ?? -1, fileName: parsed.file_name ?? '', data: parsed.file_data ?? '' })
    return { ok: true, status: 200, json: async () => ({ file_info: 'fake-file-info' }), text: async () => '' }
  }
  sent.push({ content: parsed.content ?? '', msgType: parsed.msg_type ?? -1 })
  return { ok: true, status: 200, json: async () => ({}), text: async () => '' }
}

const listeners: Record<string, ((...args: unknown[]) => void)[]> = {}
const tools = new Map<string, { name: string; execute: Function }>()
const promptLog: string[] = []

const fakeTts = {
  snapshot: () => ({
    selected: 'deepseek-tts',
    providers: [{
      id: 'deepseek-tts',
      name: 'DeepSeek',
      voice: 'stella',
      voices: ['stella', 'tide'],
      availability: { phase: 'ready' },
    }],
  }),
  resolve(request: { text: string; voice?: string }) {
    return {
      text: request.text,
      voice: request.voice ?? 'default',
      provider: {
        info: {
          id: 'deepseek-tts',
          name: 'DeepSeek',
          audio: { encoding: 'pcm-s16le', sampleRate: 24000 },
          maxCharacters: 2000,
          voices: ['default'],
        },
      },
    }
  },
  async *synthesize(_spec: unknown) {
    // 24kHz 单声道 16bit：0.1 秒静音 = 4800 字节
    yield new Uint8Array(2400)
    yield new Uint8Array(2400)
  },
}

const toolService = {
  register: (tool: { name: string; execute: Function }) => { tools.set(tool.name, tool) },
  getAll: () => [...tools.values()],
  get: (name: string) => tools.get(name),
}

const ctx = {
  // 模块级 inject 之后宿主直接挂上 tools 服务。
  tools: toolService,
  on(name: string, listener: (...args: unknown[]) => void) {
    listeners[name] = [...(listeners[name] ?? []), listener]
    return () => {}
  },
  inject(_deps: string[], callback: (scope: { tools: { register: (tool: { name: string; execute: Function }) => void } }) => void) {
    callback({ tools: { register: (tool) => { tools.set(tool.name, tool) } } })
    return () => {}
  },
  get(name: string) {
    if (name === 'sessionController') {
      return {
        prompt: async (request: { sessionId: string; mode: string; content: { text: string }[] }) => {
          promptLog.push(`${request.mode}:${request.sessionId}:${request.content[0]?.text ?? ''}`)
          return { accepted: true }
        },
      }
    }
    if (name === 'agents') {
      return {
        create: async (options: { sessionId: string; meta?: { cwd?: string } }) => {
          agentCreates.push({ sessionId: options.sessionId, meta: options.meta ?? {} })
          return {}
        },
      }
    }
    if (name === 'workspaceRegistry') {
      return {
        resolveByPath: (path: string) => ({
          id: `ws:${path}`,
          path,
          attachSession: async (sessionId: string) => {
            attached.push(sessionId)
          },
        }),
      }
    }
    if (name === 'textToSpeech') return fakeTts
    return undefined
  },
}

const emit = (sessionId: string, event: unknown): void => {
  for (const listener of listeners['session/event'] ?? []) listener({ header: { id: sessionId } }, event)
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60))

let failures = 0
function check(label: string, condition: boolean, detail = ''): void {
  if (condition) console.log(`  ✓ ${label}`)
  else {
    failures += 1
    console.error(`  ✗ ${label} ${detail}`)
  }
}

const WATCHED = 'session-aabbccdd-1111-2222-3333-444455556666'
/** 官方 QQ 插件 model-prefs.json 里绑定的会话：必须永不回环。 */
const QQ_BOUND = 'session-00000000-0000-4000-8000-000000000001'

// 身份与会话映射全部来自临时目录里的假数据，不依赖本机真实的 ~/.dsh 和 ~/.dsh-qqbot。
const FIXTURE_APP_ID = '1000000001'
const FIXTURE_OPENID = 'OPENID-FIXTURE-0000000000000000000001'
const fixtureRoot = mkdtempSync(join(tmpdir(), 'qqbot-addons-smoke-'))
const fixtureCwd = join(fixtureRoot, 'workspace')
const fixtureDsh = join(fixtureRoot, 'dsh')
const fixtureQqbot = join(fixtureRoot, 'qqbot')
mkdirSync(fixtureCwd, { recursive: true })
mkdirSync(join(fixtureDsh, 'profiles', 'test'), { recursive: true })
mkdirSync(fixtureQqbot, { recursive: true })
writeFileSync(join(fixtureDsh, 'profiles', 'test', 'cordis.patch.yml'), [
  '- id: im-qqbot',
  '  config:',
  `    appId: "${FIXTURE_APP_ID}"`,
  '    appSecret: fixture-secret-not-real',
  '    access:',
  '      c2cMode: allowlist',
  '      c2cAllow:',
  `        - ${FIXTURE_OPENID}`,
  `    cwd: ${fixtureCwd}`,
  '',
].join('\n'))
writeFileSync(join(fixtureQqbot, 'model-prefs.json'), JSON.stringify({
  sessionIds: { [`qqbot:${FIXTURE_APP_ID}:c2c:${FIXTURE_OPENID}`]: QQ_BOUND },
}))
process.env.DSH_HOME = fixtureDsh
process.env.DSH_PROFILE = 'test'
process.env.DSH_QQBOT_HOME = fixtureQqbot
process.on('exit', () => { rmSync(fixtureRoot, { recursive: true, force: true }) })

apply(ctx as never, { watch: [WATCHED, QQ_BOUND], sendDelayMs: 0, maxChars: 900 })

console.log('\n[1] 工具注册 + 身份自动发现')
check('bridge_send 已注册', tools.has('bridge_send'))
check('bridge_control 已注册', tools.has('bridge_control'))
check('session_create 已注册', tools.has('session_create'))
check('voice_say 已注册', tools.has('voice_say'))
check('voice_list 已注册', tools.has('voice_list'))
const statusTool = tools.get('bridge_control')
const status = String(await statusTool?.execute({ action: 'status' }))
console.log(status.split('\n').map((line) => `     ${line}`).join('\n'))
check('从官方插件配置发现了 appId', status.includes(FIXTURE_APP_ID), status)
check('发现了 openid', status.includes(FIXTURE_OPENID), status)
check('列出了官方插件绑定的会话', status.includes(QQ_BOUND), status)
check('状态里有 TTS 就绪', status.includes('DeepSeek(deepseek-tts) ready'), status)
check('新建会话默认 cwd 来自官方插件', status.includes(`新建会话 cwd: ${fixtureCwd}`), status)

console.log('\n[2] 回传：正常 assistant/message')
emit(WATCHED, { type: 'assistant/message', seq: 5, data: { message: { content: [{ type: 'text', text: 'hello from bridge' }] } } })
emit(WATCHED, { type: 'turn/end', seq: 6, data: { reason: { kind: 'completed' } } })
await tick()
check('发出 1 条', sent.length === 1, `实际 ${sent.length}`)
check('带会话前缀', (sent[0]?.content ?? '').startsWith('【会话 aabbccdd】'), sent[0]?.content)
check('正文完整', (sent[0]?.content ?? '').includes('hello from bridge'))
check('msg_type=0 纯文本', sent[0]?.msgType === 0)
check('先取 token 再发消息', calls[0]?.includes('getAppAccessToken') === true)
check('发到 c2c 单聊接口', calls[1]?.includes(`/v2/users/${FIXTURE_OPENID}/messages`) === true, calls[1])

console.log('\n[3] 去重：同 seq 重放不再发')
const beforeDedupe = sent.length
emit(WATCHED, { type: 'assistant/message', seq: 5, data: { message: { content: [{ type: 'text', text: 'hello from bridge' }] } } })
await tick()
check('没有新增', sent.length === beforeDedupe, `新增 ${sent.length - beforeDedupe}`)

console.log('\n[4] 长文本分片')
const long = Array.from({ length: 150 }, (_v, index) => `第 ${index} 行内容填充填充填充`).join('\n')
const beforeLong = sent.length
emit(WATCHED, { type: 'assistant/message', seq: 9, data: { message: { content: [{ type: 'text', text: long }] } } })
await tick()
const produced = sent.length - beforeLong
check(`切成多条（${produced} 条）`, produced >= 3)
check('每条不超上限', sent.slice(beforeLong).every((message) => message.content.length <= 900))

console.log('\n[5] 回环防护：官方插件绑定的会话即使被跟踪也不转发')
const beforeLoop = sent.length
emit(QQ_BOUND, { type: 'assistant/message', seq: 99, data: { message: { content: [{ type: 'text', text: '不应转发' }] } } })
await tick()
check('没有转发', sent.length === beforeLoop, `新增 ${sent.length - beforeLoop}`)

console.log('\n[6] 未跟踪会话不转发')
const beforeOther = sent.length
emit('session-deadbeef-9999', { type: 'assistant/message', seq: 1, data: { message: { content: [{ type: 'text', text: 'nope' }] } } })
await tick()
check('没有转发', sent.length === beforeOther)

console.log('\n[7] bridge_send 投递、自动跟踪、notify 附加回信地址')
const sendTool = tools.get('bridge_send')
const CALLER = 'session-caller-0001'
const plain = String(await sendTool?.execute({ sessionId: 'session-one-way', text: '只是通知' }, { agent: { id: CALLER } }))
check('返回已投递', plain.includes('已投递'), plain)
check('默认也自动跟踪并转发', plain.includes('会转发到 QQ'), plain)
check('默认不附回信地址', !plain.includes('已附上回信地址'), plain)
check('确实调用了 prompt', promptLog.some((line) => line.includes('session-one-way')), promptLog.join(' | '))
check('默认用 steer 插话投递', promptLog.some((line) => line.startsWith('steer:session-one-way:')), promptLog.join(' | '))
check('返回写明 mode=steer', plain.includes('mode=steer'), plain)
check('默认正文里没有回信地址', promptLog.filter((line) => line.includes('session-one-way')).every((line) => !line.includes('回信地址')), promptLog.join(' | '))
const queued = String(await sendTool?.execute({ sessionId: 'session-one-way', text: '排到当前轮之后', mode: 'queue' }, { agent: { id: CALLER } }))
check('显式 mode=queue 被忽略，仍按 steer 插话',
  queued.includes('mode=steer')
    && promptLog.some((line) => line.startsWith('steer:session-one-way:排到当前轮之后'))
    && !promptLog.some((line) => line.startsWith('queue:')),
  `${queued} | ${promptLog.join(' | ')}`)
emit('session-one-way', { type: 'assistant/message', seq: 1, data: { message: { content: [{ type: 'text', text: 'one way reply' }] } } })
await tick()
check('回复照常转发', sent.some((message) => message.content.includes('one way reply')))

const reply = String(await sendTool?.execute({ sessionId: 'session-new-one', text: '把 X 改成 Y', notify: true }, { agent: { id: CALLER } }))
check('notify: true 也返回已投递', reply.includes('已投递'), reply)
check('返回写明附上了回信地址', reply.includes(`已附上回信地址 ${CALLER}`), reply)
check('投递正文带上 caller 会话 id', promptLog.some((line) => line.includes('session-new-one') && line.includes('回信地址') && line.includes(CALLER)), promptLog.join(' | '))
check('回信提示不再写死 queue', !promptLog.some((line) => line.includes('session-new-one') && line.includes('mode: "queue"')), promptLog.join(' | '))
emit('session-new-one', { type: 'assistant/message', seq: 1, data: { message: { content: [{ type: 'text', text: 'auto watched' }] } } })
await tick()
check('自动跟踪后能转发', sent.some((message) => message.content.includes('auto watched')))

console.log('\n[8] 可以把回信送回 QQ 绑定会话（回信通道）')
const back = String(await sendTool?.execute({ sessionId: QQ_BOUND, text: 'cua 修好了' }, {}))
check('投递成功而非拒绝', back.includes('已投递'), back)
emit(QQ_BOUND, { type: 'assistant/message', seq: 1, data: { message: { content: [{ type: 'text', text: 'qq side reply' }] } } })
await tick()
check('绑定会话不重复转发（官方插件负责）', !sent.some((message) => message.content.includes('qq side reply')))

console.log('\n[9] turn/end 错误会转发')
const beforeError = sent.length
emit(WATCHED, { type: 'turn/end', seq: 20, data: { reason: { kind: 'error', message: '工具崩了' } } })
await tick()
check('发出一条告警', sent.length === beforeError + 1 && (sent.at(-1)?.content ?? '').includes('工具崩了'), sent.at(-1)?.content)

console.log('\n[10] 空转超时：自动跟踪的会过期，显式 add 的不超时')
const statusAfterSend = String(await statusTool?.execute({ action: 'status' }))
check('bridge_send 的会话标记为会自动超时', statusAfterSend.includes('空转 10 分钟自动取消'), statusAfterSend)
check('默认投递也会进跟踪列表', statusAfterSend.includes('session-one-way'), statusAfterSend)
await statusTool?.execute({ action: 'add', sessionId: 'session-pinned-one' })
const statusAfterAdd = String(await statusTool?.execute({ action: 'status' }))
check('add 的会话标记为固定', statusAfterAdd.includes('固定'), statusAfterAdd)

console.log('\n[11] session_create：用官方插件 cwd 建会话并挂工作区')
const createTool = tools.get('session_create')
const created = String(await createTool?.execute({}, {}))
check('返回会话 id', /已新建会话 session-[0-9a-f-]{36}/.test(created), created)
check('用了官方插件的 cwd', created.includes(fixtureCwd), created)
const createdId = /已新建会话 (session-[0-9a-f-]{36})/.exec(created)?.[1] ?? ''
check('agents.create 收到 sessionId', agentCreates.some((call) => call.sessionId === createdId), JSON.stringify(agentCreates))
check('meta.cwd 传给了宿主', agentCreates.some((call) => call.meta.cwd === fixtureCwd), JSON.stringify(agentCreates))
check('已挂到工作区', attached.includes(createdId), attached.join(','))
emit(createdId, { type: 'assistant/message', seq: 1, data: { message: { content: [{ type: 'text', text: '新会话回复' }] } } })
await tick()
check('新会话的回复自动转发', sent.some((message) => message.content.includes('新会话回复')))

console.log('\n[12] session_create 带首个任务')
const created2 = String(await createTool?.execute({ text: '写个 hello world' }, { agent: { id: CALLER } }))
const createdId2 = /已新建会话 (session-[0-9a-f-]{36})/.exec(created2)?.[1] ?? ''
check('首个任务已投递', promptLog.some((line) => line.includes(`${createdId2}:写个 hello world`)), promptLog.join(' | '))
check('首个任务也按 steer 插话投递', promptLog.some((line) => line.startsWith(`steer:${createdId2}:`)), promptLog.join(' | '))
check('返回里带投递结果', created2.includes('已投递'), created2)
check('首个任务带上回信地址', promptLog.some((line) => line.includes(`${createdId2}:写个 hello world`) && line.includes(CALLER)), promptLog.join(' | '))

console.log('\n[13] session_create 拒绝不存在的目录')
const badCwd = String(await createTool?.execute({ cwd: '/nonexistent/nope' }, {}))
check('返回失败', badCwd.includes('失败'), badCwd)

console.log('\n[14] voice_say：合成 → 上传 → 语音消息')
const voiceTool = tools.get('voice_say')
const uploadsBefore = uploads.length
const sentBefore = sent.length
const voiceReply = String(await voiceTool?.execute({ text: '你好，这是语音测试' }, {}))
check('返回已发送', voiceReply.includes('语音已发送'), voiceReply)
check('调用了一次上传', uploads.length === uploadsBefore + 1, `实际 ${uploads.length - uploadsBefore}`)
const upload = uploads.at(-1)
check('file_type=3（语音）', upload?.fileType === 3, String(upload?.fileType))
check('短语音默认用 WAV', (upload?.fileName ?? '').endsWith('.wav'), upload?.fileName)
const audioBytes = Buffer.from(upload?.data ?? '', 'base64')
check('上传的是 RIFF/WAVE', audioBytes.subarray(0, 4).toString() === 'RIFF' && audioBytes.subarray(8, 12).toString() === 'WAVE', audioBytes.subarray(0, 12).toString())
check('WAV 头 44 字节 + 4800 字节 PCM', audioBytes.length === 4844, String(audioBytes.length))
check('采样率写进头部 24000', audioBytes.readUInt32LE(24) === 24000, String(audioBytes.readUInt32LE(24)))
const silkMod = await import('silk-wasm').catch(() => undefined)
check('silk-wasm 可加载（长语音体积兜底）', typeof (silkMod as { encode?: unknown } | undefined)?.encode === 'function')
check('发出一条语音消息', sent.length === sentBefore + 1, `实际 ${sent.length - sentBefore}`)
check('msg_type=7', sent.at(-1)?.msgType === 7, String(sent.at(-1)?.msgType))
check('用的是上传拿到的 file_info', calls.at(-1)?.includes('/messages') === true, calls.at(-1))

console.log('\n[14b] 长文本按句切成多条语音')
const longSpeech = '第一句讲背景。第二句讲做法！第三句讲结果？' + '填充内容'.repeat(80) + '。收尾一句。'
const parts = splitForVoice(longSpeech, 300)
check('切成了多条', parts.length >= 2, String(parts.length))
check('每段不超上限', parts.every((part) => part.length <= 300), parts.map((part) => part.length).join(','))
check('拼回去内容不丢', parts.join('').replace(/\s/g, '') === longSpeech.replace(/\s/g, ''))
check('短文本原样返回', splitForVoice('就一句话。', 300).length === 1)

console.log('\n[15] voice_list 列出 provider 与音色')
const listTool = tools.get('voice_list')
const voices = String(await listTool?.execute({}, {}))
console.log(voices.split('\n').map((line) => `     ${line}`).join('\n'))
check('列出 provider 名称', voices.includes('DeepSeek（deepseek-tts）'), voices)
check('列出可用音色', voices.includes('stella') && voices.includes('tide'), voices)
check('音色带中文名', voices.includes('stella（海星，女声）') && voices.includes('tide（暗潮，男声）'), voices)
check('标出当前音色', voices.includes('当前音色: stella'), voices)

console.log('\n[16] voice_say 空文本被拒')
const emptyVoice = String(await voiceTool?.execute({ text: '   ' }, {}))
check('返回失败', emptyVoice.includes('失败'), emptyVoice)

console.log('\n[17] 宿主注入的 volatile 配置被解包')
const volatileConfig = {
  maxChars: createVolatile(950),
  watch: createVolatile(['*']),
  autoWatch: createVolatile(false),
  voice: {
    enabled: createVolatile(false),
    voice: createVolatile('tide'),
    format: createVolatile('silk'),
    maxChars: createVolatile(120),
  },
}
const live = liveConfig(volatileConfig as never)
check('maxChars 解包为数字', live.maxChars === 950, String(live.maxChars))
check('watch 解包为数组', Array.isArray(live.watch) && live.watch[0] === '*', JSON.stringify(live.watch))
check('autoWatch 解包为布尔', live.autoWatch === false, String(live.autoWatch))
check('voice.enabled 解包为布尔', live.voice.enabled === false, String(live.voice.enabled))
check('voice.voice 解包为字符串', live.voice.voice === 'tide', String(live.voice.voice))
check('voice.maxChars 解包为数字', live.voice.maxChars === 120, String(live.voice.maxChars))
check('缺省字段回落默认值', live.sendDelayMs === DEFAULT_CONFIG.sendDelayMs, String(live.sendDelayMs))
updateVolatile(volatileConfig.voice.maxChars, createVolatile(200))
check('热更新后读到新值', live.voice.maxChars === 200, String(live.voice.maxChars))

console.log('\n[18] apply 能吃下宿主那种 volatile 配置')
let applyError: unknown
try {
  apply(ctx as never, volatileConfig as never)
} catch (error) {
  applyError = error
}
check('apply 不抛异常', applyError === undefined, applyError instanceof Error ? applyError.message : String(applyError))
const statusAfter = String(await tools.get('bridge_control')?.execute({ action: 'status' }))
check('状态里用的是解包后的值（语音关闭、文本上限 950）',
  statusAfter.includes('语音: 关闭') && statusAfter.includes('单条上限 950 字'),
  statusAfter.split('\n').filter((line) => line.startsWith('语音') || line.startsWith('单条上限')).join(' | '))

console.log(`\n结果：${failures === 0 ? '全部通过' : `${failures} 项失败`}`)
process.exit(failures > 0 ? 1 : 0)
