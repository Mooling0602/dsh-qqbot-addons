/**
 * QQ 扩展的配置表单（Client 半）。
 *
 * 结构照搬官方插件 dsh-span-compaction 的 dist/client.js：用 ui-primitives 的
 * SettingsForm / SettingsValueField / Switch / SettingsFormModel 画表单，草稿与
 * 保存交给模型，自己不再抄 CSS、也不自造按钮。唯一保留的少量行内样式只引用
 * 主题 token，来源同样是 span-compaction 的 settings-page。
 *
 * 一个坑：SettingsFormModel 只认顶层字段（写路径固定成 [field]），而我们的
 * schema 里语音设置在 voice.* 下，所以用 flattenScope 把页面上的扁平字段名
 * （如 'voice.enabled'）映射回真实的嵌套路径。
 */

window.__ModuleLoader__.load({
  id: 'dsh-qqbot-addons',
  factory(require) {
    const React = require('react');
    const primitives = require('@deepseek-ai/dsh-client-ui-primitives');
    const h = React.createElement;

    const {
      SettingsForm, SettingsValueField, Switch, SettingsFormModel, settingsNumberField, settingsTextField,
    } = primitives;

    /** 语言字典命名空间。 */
    const NS = 'qqbotAddonsClient';
    /** 宿主为这个插件登记的配置命名空间 = patch 里的 entry id。 */
    const ENTRY_ID = 'qqbot-addons';
    /** plugins.row.config 是 keyed slot，key = <包名>#<row id>。 */
    const ROW_CONFIG_KEY = 'dsh-qqbot-addons#qqbot-addons';

    /**
     * 表单字段，顺序即显示顺序。
     * `field` 是扁平名（点了就是真实路径），`kind` 决定用哪个控件与哪种 spec。
     */
    const FIELDS = [
      { field: 'cwd', kind: 'text' },
      { field: 'voice.enabled', kind: 'switch' },
      { field: 'voice.voice', kind: 'text' },
      { field: 'voice.format', kind: 'select', choices: ['auto', 'wav', 'silk'] },
      { field: 'voice.maxChars', kind: 'number' },
      { field: 'autoWatch', kind: 'switch' },
      { field: 'autoWatchTtlMinutes', kind: 'number' },
      { field: 'maxChars', kind: 'number' },
      { field: 'maxPerMinute', kind: 'number' },
      { field: 'sendDelayMs', kind: 'number' },
      { field: 'watch', kind: 'list' },
      { field: 'exclude', kind: 'list' },
    ];

    const zh = {
      unavailable: '宿主没有把这份配置暴露给页面，先确认插件已启用。',
      readOnly: '当前宿主文档是只读的，改不了配置。',
      save: '保存',
      saving: '保存中…',
      saveFailed: '保存失败：宿主拒绝了这次修改。',
      overridden: '默认',
      reset: '重置',
      invalid: '这个值不合法。',
      'cwd.label': '新建会话工作区',
      'cwd.hint': '新建会话的默认目录；留空沿用官方 QQ 插件配置里的 cwd。',
      'voice.enabled.label': '启用语音',
      'voice.enabled.hint': '关掉后 voice_say 直接报错，不再合成语音。',
      'voice.voice.label': '音色',
      'voice.voice.hint': '偏好音色 id；留空用 provider 默认。可用值见 voice_list。',
      'voice.format.label': '音频格式',
      'voice.format.hint': 'auto：WAV 为主，超过 3.5MB 转 SILK；也可填 wav 或 silk。',
      'voice.maxChars.label': '单条语音字数上限',
      'voice.maxChars.hint': '超出后按句切成多条语音。',
      autoWatch: '自动跟踪投递会话',
      'autoWatch.label': '自动跟踪投递会话',
      'autoWatch.hint': '通过工具投递或新建的会话自动跟踪，回复转发到 QQ。',
      'autoWatchTtlMinutes.label': '空转超时（分钟）',
      'autoWatchTtlMinutes.hint': '自动跟踪的空转上限；0 表示永不超时。',
      'maxChars.label': '单条文本字数上限',
      'maxChars.hint': '超出后在换行处切分。',
      'maxPerMinute.label': '每分钟条数上限',
      'maxPerMinute.hint': '单聊主动消息官方上限是每分钟 20 条。',
      'sendDelayMs.label': '发送间隔（毫秒）',
      'sendDelayMs.hint': '相邻两条消息之间的等待时间。',
      'watch.label': '启动时跟踪的会话',
      'watch.hint': '会话 id，空格或逗号分隔；填 * 表示跟踪全部会话。',
      'exclude.label': '永不转发的会话',
      'exclude.hint': '会话 id，空格或逗号分隔。',
    };
    const en = {
      unavailable: 'The host does not expose this configuration to the page.',
      readOnly: 'The host document is read-only.',
      save: 'Save',
      saving: 'Saving…',
      saveFailed: 'Save failed: the host refused this change.',
      overridden: 'default',
      reset: 'Reset',
      invalid: 'This value is not valid.',
      'cwd.label': 'New session working directory',
      'cwd.hint': 'Default directory for new sessions; empty reuses the official QQ plugin cwd.',
      'voice.enabled.label': 'Enable voice replies',
      'voice.enabled.hint': 'When off, voice_say fails instead of synthesizing audio.',
      'voice.voice.label': 'Voice',
      'voice.voice.hint': 'Preferred voice id; empty uses the provider default. See voice_list.',
      'voice.format.label': 'Audio format',
      'voice.format.hint': 'auto prefers WAV and switches to SILK above 3.5MB; or wav / silk.',
      'voice.maxChars.label': 'Voice characters per message',
      'voice.maxChars.hint': 'Longer text is split by sentence into several voice messages.',
      'autoWatch.label': 'Follow delivered sessions',
      'autoWatch.hint': 'Sessions reached by bridge_send or session_create are followed and forwarded to QQ.',
      'autoWatchTtlMinutes.label': 'Idle timeout (minutes)',
      'autoWatchTtlMinutes.hint': 'Idle limit for followed sessions; 0 never expires.',
      'maxChars.label': 'Text characters per message',
      'maxChars.hint': 'Longer text splits at line breaks.',
      'maxPerMinute.label': 'Messages per minute',
      'maxPerMinute.hint': 'The official proactive limit is 20 per minute.',
      'sendDelayMs.label': 'Send spacing (ms)',
      'sendDelayMs.hint': 'Wait between two consecutive messages.',
      'watch.label': 'Sessions followed at startup',
      'watch.hint': 'Session ids separated by spaces or commas; * follows every session.',
      'exclude.label': 'Sessions never forwarded',
      'exclude.hint': 'Session ids separated by spaces or commas.',
    };

    // 与 dsh-span-compaction 的 settings-page 同款布局，只引用主题 token。
    const STYLE = {
      field: {
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        padding: '12px 0',
        borderBottom: '0.5px solid var(--dsw-alias-border-l2)',
      },
      head: { display: 'flex', alignItems: 'center', gap: 8 },
      labelGroup: { display: 'flex', alignItems: 'center', gap: 4, flex: 1, minWidth: 0 },
      label: { fontSize: 13, fontWeight: 500, lineHeight: 1.5, color: 'var(--dsw-alias-label-primary)' },
      badges: { display: 'inline-flex', alignItems: 'center', gap: 8 },
      reset: {
        border: 'none',
        background: 'none',
        padding: 0,
        font: 'inherit',
        fontSize: 12,
        lineHeight: 1.5,
        color: 'var(--dsw-alias-label-secondary)',
        cursor: 'pointer',
      },
      hint: { margin: 0, fontSize: 12, lineHeight: 1.5, color: 'var(--dsw-alias-label-tertiary)' },
      tag: {
        padding: '0 6px',
        border: '0.5px solid var(--dsw-alias-border-l2)',
        borderRadius: 'var(--dsw-radius-sm)',
        fontSize: 12,
        lineHeight: '20px',
        color: 'var(--dsw-alias-label-secondary)',
      },
    };

    const hasOwn = (value, key) => value !== null && typeof value === 'object' && Object.hasOwn(value, key);

    /** 沿路径读一层配置；返回 { has, value } 以便区分「没写」和「写了 undefined」。 */
    function readPath(root, path) {
      let cursor = root;
      for (const key of path) {
        if (!hasOwn(cursor, key)) return { has: false, value: undefined };
        cursor = cursor[key];
      }
      return { has: true, value: cursor };
    }

    /** 把一层配置（value / base / user）投影成扁平字段表。 */
    function projectLayer(layer) {
      if (layer === null || typeof layer !== 'object') return undefined;
      const flat = {};
      for (const field of FIELDS) {
        const found = readPath(layer, field.field.split('.'));
        if (found.has) flat[field.field] = found.value;
      }
      return flat;
    }

    /**
     * 把宿主的配置表单适配成 SettingsFormModel 认的顶层字段视图。
     * 读时摊平，写时把 ['voice.enabled'] 还原成 ['voice', 'enabled']。
     */
    function flattenScope(scope) {
      return {
        getSnapshot() {
          const snapshot = scope.getSnapshot();
          return {
            ...snapshot,
            value: projectLayer(snapshot.value),
            base: projectLayer(snapshot.base),
            user: projectLayer(snapshot.user),
          };
        },
        subscribe(listener) {
          return scope.subscribe(listener);
        },
        mutate(ops, revision) {
          return scope.mutate(
            ops.map((op) => ({
              ...op,
              path: op.path.length === 1 ? op.path[0].split('.') : op.path,
            })),
            revision,
          );
        },
      };
    }

    /** 开关字段：'on' / 'off' 文本往返。 */
    function booleanSpec(field) {
      return {
        field,
        format: (value) => (value === true ? 'on' : value === false ? 'off' : ''),
        parse: (text) => {
          if (text === 'on') return { kind: 'set', value: true };
          if (text === 'off') return { kind: 'set', value: false };
          return undefined;
        },
      };
    }

    /** 枚举字段：只接受声明的取值。 */
    function choiceSpec(field, choices) {
      return {
        field,
        format: (value) => (typeof value === 'string' ? value : ''),
        parse: (text) => {
          const trimmed = text.trim();
          if (trimmed === '') return { kind: 'clear' };
          return choices.includes(trimmed) ? { kind: 'set', value: trimmed } : undefined;
        },
      };
    }

    /** 列表字段：空白或逗号分隔。 */
    function listSpec(field) {
      return {
        field,
        format: (value) => (Array.isArray(value) ? value.join(' ') : ''),
        parse: (text) => ({
          kind: 'set',
          value: text.split(/[\s,]+/).filter((item) => item !== ''),
        }),
      };
    }

    function specOf(field) {
      if (field.kind === 'switch') return booleanSpec(field.field);
      if (field.kind === 'number') return settingsNumberField(field.field);
      if (field.kind === 'select') return choiceSpec(field.field, field.choices);
      if (field.kind === 'list') return listSpec(field.field);
      return settingsTextField(field.field);
    }

    const SPECS = FIELDS.map(specOf);

    /** 开关行：官方 SpanSettingsPage 的排版。 */
    function SwitchRow(props) {
      return h('div', { style: STYLE.field },
        h('div', { style: STYLE.head },
          h('div', { style: STYLE.labelGroup }, h('span', { style: STYLE.label }, props.label)),
          props.overridden
            ? h('span', { style: STYLE.badges },
              h('span', { style: STYLE.tag }, props.overriddenLabel),
              h('button', {
                type: 'button', style: STYLE.reset, disabled: props.disabled, onClick: props.onReset,
              }, props.resetLabel))
            : null,
          h(Switch, {
            checked: props.checked,
            label: props.label,
            disabled: props.disabled,
            onChange: props.onChange,
          })),
        h('p', { style: STYLE.hint }, props.hint));
    }

    /** 表单页：草稿、覆盖标记、保存与放弃全由 SettingsFormModel 决定。 */
    function ConfigPage(props) {
      const state = React.useSyncExternalStore(props.store.subscribe, props.store.getSnapshot);
      const t = props.t;
      const labels = {
        unavailable: t('unavailable'),
        readOnly: t('readOnly'),
        saveFailed: t('saveFailed'),
        save: t('save'),
        saving: t('saving'),
      };
      const disabled = !state.writable || state.saving;
      const controls = FIELDS.map((field) => {
        const fieldState = state.fields[field.field];
        const label = t(`${field.field}.label`);
        const hint = t(`${field.field}.hint`);
        if (field.kind === 'switch') {
          return h(SwitchRow, {
            key: field.field,
            label,
            hint,
            checked: fieldState.text === 'on',
            overridden: fieldState.overridden,
            disabled,
            overriddenLabel: t('overridden'),
            resetLabel: t('reset'),
            onChange: (next) => { props.edit(field.field, next ? 'on' : 'off'); },
            onReset: () => { props.resetField(field.field); },
          });
        }
        return h(SettingsValueField, {
          key: field.field,
          id: `qqbot-addons-${field.field.replace(/\./g, '-')}`,
          label,
          hint,
          text: fieldState.text,
          overridden: fieldState.overridden,
          invalid: fieldState.invalid,
          overriddenLabel: t('overridden'),
          resetLabel: t('reset'),
          invalidLabel: t('invalid'),
          disabled,
          numeric: field.kind === 'number',
          onEdit: (text) => { props.edit(field.field, text); },
          onReset: () => { props.resetField(field.field); },
        });
      });
      return h(SettingsForm, {
        labels,
        state,
        onSave: props.save,
        onDiscard: props.discard,
      }, controls);
    }

    /** 一个配置命名空间对应一个表单模型与它发布的快照。 */
    class Controller {
      constructor(scope) {
        this.model = new SettingsFormModel(flattenScope(scope), SPECS);
        this.store = this.model.bind(() => this.projection());
      }

      projection() {
        const fields = {};
        for (const field of FIELDS) fields[field.field] = this.model.field(field.field);
        return { ...this.model.shell(), fields };
      }

      inject() {
        return { store: this.store, ...this.model.actions() };
      }

      dispose() {
        this.model.dispose();
      }
    }

    return {
      inject: ['slots', 'configForms', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'qqbot-addons: client locale');
        ctx.effect(() => ctx.configForms.whileServed([ENTRY_ID], () => {
          const controller = new Controller(ctx.configForms.get(ENTRY_ID));
          const disposeSlot = ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
            name: 'plugins.row.config',
            key: ROW_CONFIG_KEY,
            locale: NS,
            inject: () => controller.inject(),
          }, ConfigPage));
          return () => {
            disposeSlot?.();
            controller.dispose();
          };
        }), 'qqbot-addons: row config form');
      },
    };
  },
});
