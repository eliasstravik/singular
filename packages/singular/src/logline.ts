import { AsyncLocalStorage } from "node:async_hooks"
import pino from "pino"

export type LogLevel = "info" | "warn" | "error"
export type Log = (message: string, level?: LogLevel, fields?: Record<string, unknown>) => void
export const requestLog = new AsyncLocalStorage<{ requestId: string; actor?: string }>()

export function logActor(id: string) {
  const request = requestLog.getStore()
  if (request) request.actor = id
}

export function logPath(url: string | undefined) {
  const path = (url ?? "/").split("?")[0]!
  return path
    .replace(/(\/agent\/(?:file|l)\/)[^/]+/g, "$1:hidden")
    .replace(/(\/(?:_files|_vault)\/)[^?]+/g, "$1:hidden")
    .replace(/(\/sign-in\/(?:owner|invite|reset)\/)[^/]+/g, "$1:hidden")
    .replace(/(\/join\/)[^/]+/g, "$1:hidden")
}

export function realLog(print: (line: string) => void, source: string): Log {
  if (process.env.SINGULAR_LOG === "text") return (message, level) => print(level === "error" ? `error: ${message}` : message)
  const logger = pino({
    base: { source },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (level) => ({ level }) },
  }, { write: (line) => print(line.trimEnd()) })
  return (message, level = "info", fields) => logger[level]({ ...requestLog.getStore(), ...fields }, message)
}
