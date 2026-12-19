/**
 * 最小宿主 shim：本项目不装 @types/node（插件运行时零依赖，只做类型检查）。
 * 只声明本插件实际用到的 Node 内置模块与全局对象，避免拉入完整类型包。
 */

declare module 'node:crypto' {
  export function randomUUID(): string
}

declare module 'node:fs' {
  export function readFileSync(path: string, options: 'utf8'): string
  export function readdirSync(path: string): string[]
  export function existsSync(path: string): boolean
  export function statSync(path: string): { isDirectory(): boolean }
  export function appendFileSync(path: string, data: string): void
}

declare module 'node:os' {
  export function homedir(): string
}

declare module 'node:path' {
  export function join(...parts: string[]): string
  export function resolve(...parts: string[]): string
  export function isAbsolute(path: string): boolean
  export function dirname(path: string): string
}

declare module 'node:url' {
  export function fileURLToPath(url: string | URL): string
}

declare const console: {
  log(...data: unknown[]): void
  warn(...data: unknown[]): void
  error(...data: unknown[]): void
}

declare function setTimeout(handler: () => void, timeout?: number): unknown
declare function clearTimeout(handle: unknown): void
declare function setInterval(handler: () => void, timeout?: number): unknown
declare function clearInterval(handle: unknown): void
declare function encodeURIComponent(value: string): string
declare function btoa(value: string): string

interface RequestInit {
  method?: string
  headers?: Record<string, string>
  body?: string
}

interface Response {
  readonly ok: boolean
  readonly status: number
  json(): Promise<unknown>
  text(): Promise<string>
}

declare const fetch: (input: string, init?: RequestInit) => Promise<Response>

interface AbortSignal {
  readonly aborted: boolean
  readonly reason?: unknown
  addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void
  removeEventListener(type: 'abort', listener: () => void): void
}

declare class AbortController {
  readonly signal: AbortSignal
  abort(reason?: unknown): void
}

declare const process: {
  readonly env: Record<string, string | undefined>
  readonly pid: number
  cwd(): string
}

interface ImportMeta {
  readonly url: string
}
