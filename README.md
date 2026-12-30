# dsh-qqbot-addons

在官方 QQ 机器人插件（`@tencent-connect/dsh-qqbot`）之上加三件事，不替换、不修改它：

1. **会话桥接**：把其它 DSH 会话的回复转发到 QQ；模型也能用工具把消息投递进别的会话。
2. **新建会话**：从 QQ 里直接开一个新会话，工作目录默认沿用官方 QQ 插件配置里的 `cwd`。
3. **语音回复**：调用宿主 read-aloud 的 TTS 合成语音，以 QQ 语音消息发出去。

身份完全复用官方插件：appId / appSecret 从 profile 的 `cordis.patch.yml` 里 `- id: im-qqbot` 那条读，openid 从 `~/.dsh-qqbot/model-prefs.json` 的会话映射读，无需再填一遍。

## 安装

需要：

- Node.js ≥ 22.18（插件直接以 TypeScript 源码运行，不需要构建）
- DeepSeek Harness（在 0.3.0-rc.3 上验证过，更早版本未测试）
- 已经安装并配置好的官方 QQ 机器人插件；要用语音还需要启用 read-aloud 和一个 TTS provider（如 `deepseek-tts`）

从 GitHub 安装到指定 profile（以 `desktop` 为例）：

```sh
dsh plugin --profile desktop add github:Mooling0602/dsh-qqbot-addons
```

从本地目录安装（以 `link:` 方式装入 profile）：

```sh
dsh plugin --profile desktop add ./dsh-qqbot-addons
```

装完重启 DSH，Plugins 页里会出现「QQ 扩展」这一项。它不新增必填配置：身份、openid 和默认工作区会自动从官方 QQ 插件那边发现；想调参数就点插件行里的配置表单。

## 工具

| 工具 | 作用 |
|---|---|
| `bridge_send` | 以用户身份把一条消息投递进指定会话，让它跑一轮。始终以 `steer` **插话发送**：目标会话空闲时直接开始一轮，正在运行时不等整轮结束，而是在下一个步骤边界插入。旧的 `mode` 参数只为兼容保留，传 `queue` 也会被忽略，不会排队。传 `notify: true` 会在正文末尾附上调用方会话 id，目标会话拿它就能用 `bridge_send` 回信；不影响 QQ 转发。 |
| `bridge_control` | `add` / `remove` / `list` / `status` / `test` / `watch-all`：管理转发范围，查看身份、统计、TTS 状态。 |
| `session_create` | 新建会话，可选 `cwd`（默认取官方插件配置）与首个任务 `text`。建完自动跟踪，回复会转发到 QQ。 |
| `voice_say` | 把一段文字合成语音并发到 QQ；只在用户要求语音回复时使用。 |
| `voice_list` | 列出 TTS provider、它支持的音色 id、当前选中音色；`voice_say` 的 `voice` 参数就从这里挑。 |

## 转发规则

- 只转发**被跟踪**的会话：显式 `add` 的固定跟踪；`bridge_send` / `session_create` 会自动跟踪，但 `autoWatchTtlMinutes`（默认 10 分钟）内没有动静就自动放手。
- 官方 QQ 插件已经绑定的会话永不转发，否则会自己跟自己聊天；但允许把消息**投递进**它——那就是其他会话回信给主 Agent 的通道。
- 一条回复超过 `maxChars` 会在换行处切开分条发送；出站有 `maxPerMinute` 限速。
- 单聊主动消息额度 1000 条/天/用户、20 条/分钟；超限时错误码 `40034100` 会原样报出来。

## 语音

- 走宿主 `ctx.textToSpeech`（read-aloud bundle 提供的 `deepseek-tts`）：`resolve()` 拿 provider 的采样率，`synthesize()` 返回 `pcm-s16le`，包成 WAV 后经 `POST /v2/users/{openid}/files`（`file_type: 3`）上传，再用 `msg_type: 7` 发出。
- **WAV 直接能播**：QQ 会自己识别，实测收到的语音条带自动转文字，不需要先转 SILK。
- DeepSeek 的 provider（`deepseek-tts`）内置两个音色：`stella`（海星，女声）、`tide`（暗潮，男声）；采样率 24kHz，单次最多 5000 字。
- 长文本按句切成多条语音（`voice.maxChars`，默认 300 字一条），不会出现几分钟长的语音条。
- `voice.format`：`auto`（默认，WAV 为主，超过 3.5MB 才转 SILK）、`wav`、`silk`。SILK 体积小约 100 倍，长文本更稳；装了 `silk-wasm` 才能用。
- `voice.enabled: false` 可整体关掉；`voice.voice` 留空用宿主默认音色。

## 配置

在 Plugins 页找到「QQ 扩展」这一项，点进组件行就能看到配置表单，保存后写入 profile 的 patch。

- Host 侧：`Config` schema（[src/config.ts](src/config.ts)）里可编辑字段都标了 `.volatile()`——宿主传进 `apply` 的是 Cordis volatile 引用而不是裸值，`liveConfig()` 用 `isVolatile()` 逐字段解包成只读 getter 视图，所以设置页保存后运行时立刻读到新值，不用重启插件。
- Client 侧：[client.js](client.js) 注册 `plugins.row.config` 的 `dsh-qqbot-addons#qqbot-addons`，经 `ctx.configForms.get('qqbot-addons')` 的 `getSnapshot` / `subscribe` / `mutate` 读写；渲染直接用 `ui-primitives` 的 `SettingsFormModel` + `SettingsForm`（`SettingsValueField`、`Switch`、`settingsNumberField` / `settingsTextField`），不自造样式，只给开关行写了行内布局。
- 表单里共 12 个控件：`voice.format` 用文本框（primitives 没有 Select），`watch` / `exclude` 用空格或逗号分隔的单行文本。
- `appSecret` 是 `role('secret')`，宿主永远不把它发给页面，所以表单里没有它：要么让官方 QQ 插件提供，要么写进 profile 的 patch。

## 配置字段

```yaml
qqbot-addons:
  appId: ''                 # 留空 = 从官方插件配置发现
  appSecret: ''             # 留空 = 用官方插件的
  openid: ''                # 留空 = 从 model-prefs.json 发现
  autoWatch: true
  autoWatchTtlMinutes: 10   # 0 = 不自动超时
  maxChars: 900
  sendDelayMs: 400
  maxPerMinute: 18
  watch: []                 # 启动时跟踪的会话 id，* = 全部
  exclude: []               # 永不转发的会话 id
  cwd: ''                   # 留空 = 官方插件配置的 cwd
  voice:
    enabled: true
    voice: ''          # stella = 海星（女声），tide = 暗潮（男声）；留空 = provider 默认
    format: auto       # auto | wav | silk
    maxChars: 300      # 单条语音字数，超了按句切分
```

## 开发

```sh
npm install
npm test               # 离线冒烟：假 ctx + 假 fetch + 临时目录里的假身份，不真的发 QQ
npm run test:client    # 前端冒烟：假 __ModuleLoader__ + 假 primitives，验控件数量与读写
npm run typecheck      # tsc -p tsconfig.json
```

测试不读本机真实的 `~/.dsh` 和 `~/.dsh-qqbot`：身份与会话映射来自测试自己写入临时目录的假数据（通过 `DSH_HOME`、`DSH_PROFILE`、`DSH_QQBOT_HOME` 指向）。

发送侧只走 HTTP（`bots.qq.com` 取 token、`api.sgroup.qq.com` 发消息），不建 WebSocket，不影响官方插件的网关连接。

## 许可

MIT，见 [LICENSE](LICENSE)。

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
