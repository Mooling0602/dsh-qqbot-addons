/** 调宿主 read-aloud 的 TTS 服务，把一段文字变成可上传的 QQ 语音。 */

import { pcmToWav, warn } from './qq.ts'
import type { TextToSpeechLike } from './types.ts'

export interface VoiceAudio {
  bytes: Uint8Array
  fileName: string
  /** silk = QQ 原生语音；wav = 编不出来时的退路。 */
  format: 'silk' | 'wav'
  sampleRate: number
  /** 实际合成的字数，用于日志。 */
  characters: number
}

interface SilkWasmModule {
  encode(input: Uint8Array, sampleRate: number): Promise<{ data: Uint8Array; duration: number }>
}

let silkLoader: Promise<SilkWasmModule | undefined> | undefined

/** silk-wasm 是可选依赖：装了就编码成 silk，没装就退回 wav。 */
async function loadSilk(): Promise<SilkWasmModule | undefined> {
  silkLoader ??= (async () => {
    try {
      return (await import('silk-wasm')) as unknown as SilkWasmModule
    } catch (error) {
      warn(`silk-wasm 不可用，语音将退回 WAV：${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  })()
  return silkLoader
}

export function ttsStatus(tts: TextToSpeechLike | undefined): string {
  if (tts === undefined || typeof tts.snapshot !== 'function') {
    return '语音合成服务不可用（read-aloud bundle 未加载或没有 textToSpeech 服务）'
  }
  try {
    const snapshot = tts.snapshot()
    if (snapshot.providers.length === 0) return `语音合成：无 provider（selected=${String(snapshot.selected)}）`
    return snapshot.providers
      .map((provider) => {
        const availability = provider.availability
        const state = availability.phase === 'ready'
          ? 'ready'
          : availability.phase === 'unavailable'
            ? `unavailable(${availability.reason ?? '未知'})`
            : `failed(${availability.message ?? '未知'})`
        return `${provider.name}(${String(provider.id)}) ${state}`
      })
      .join('；')
  } catch (error) {
    return `语音合成状态读取失败：${error instanceof Error ? error.message : String(error)}`
  }
}

/** 合成一段文字；`timeoutMs` 兜底，避免长句卡死工具调用。 */
export async function synthesizeVoice(
  tts: TextToSpeechLike | undefined,
  text: string,
  voice: string | undefined,
  signal: AbortSignal | undefined,
  timeoutMs = 120_000,
  wantsSilk = false,
): Promise<VoiceAudio> {
  if (tts === undefined || typeof tts.resolve !== 'function' || typeof tts.synthesize !== 'function') {
    throw new Error('语音合成服务不可用（read-aloud bundle 未加载）')
  }
  const trimmed = text.trim()
  if (trimmed === '') throw new Error('要朗读的文字为空')

  let spec
  try {
    spec = tts.resolve(voice !== undefined && voice !== '' ? { text: trimmed, voice } : { text: trimmed })
  } catch (error) {
    const code = (error as { code?: unknown })?.code
    throw new Error(`语音合成准备失败${code === undefined ? '' : `（${String(code)}）`}：${error instanceof Error ? error.message : String(error)}`)
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error(`合成超过 ${String(timeoutMs)}ms 未完成`)), timeoutMs)
  const onCallerAbort = (): void => controller.abort((signal as AbortSignal | undefined)?.reason)
  if (signal !== undefined) {
    if (signal.aborted) controller.abort(signal.reason)
    else signal.addEventListener('abort', onCallerAbort, { once: true })
  }

  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for await (const chunk of tts.synthesize(spec, controller.signal)) {
      if (chunk.byteLength === 0) continue
      chunks.push(chunk)
      total += chunk.byteLength
    }
  } catch (error) {
    const code = (error as { code?: unknown })?.code
    throw new Error(`语音合成失败${code === undefined ? '' : `（${String(code)}）`}：${error instanceof Error ? error.message : String(error)}`)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onCallerAbort)
  }

  if (total === 0) throw new Error('语音合成没有返回任何音频数据')

  const pcm = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    pcm.set(chunk, offset)
    offset += chunk.byteLength
  }
  const sampleRate = spec.provider.info.audio.sampleRate
  const wav = pcmToWav(pcm, sampleRate)
  // QQ 的上传接口对 base64 体积敏感（约 5MB 原文件），超了就得用体积小 100 倍的 SILK。
  const needsSilk = wantsSilk || wav.byteLength > 3_500_000
  if (needsSilk) {
    const silk = await loadSilk()
    if (silk !== undefined) {
      try {
        const encoded = await silk.encode(pcm, sampleRate)
        if (encoded.data.byteLength > 0) {
          return { bytes: encoded.data, fileName: 'voice.silk', format: 'silk', sampleRate, characters: trimmed.length }
        }
      } catch (error) {
        warn(`silk 编码失败，退回 WAV：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (wantsSilk) {
      // 明确要求 SILK 却没编成，说明白比偷偷换成 WAV 好。
      throw new Error('要求 SILK 编码，但 silk-wasm 不可用或编码失败')
    }
  }
  return { bytes: wav, fileName: 'voice.wav', format: 'wav', sampleRate, characters: trimmed.length }
}
