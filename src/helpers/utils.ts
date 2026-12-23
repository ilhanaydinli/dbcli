import { log, spinner } from '@clack/prompts'

import { ValidationError } from '@/errors'
import { onKey, withEscapeIgnored } from '@/helpers/keyboard'
import { parseMongoUri } from '@/helpers/mongo-uri'
import type { DbConfig } from '@/interfaces'
import { DbType } from '@/interfaces'
import { DbNameSchema, zodValidate } from '@/validations'

const DB_TYPE_ICONS: Record<DbType, string> = {
    [DbType.Postgres]: '🐘',
    [DbType.MongoDB]: '🍃',
    [DbType.MySQL]: '🐬',
    [DbType.MariaDB]: '🦭',
    [DbType.MSSQL]: '🟦',
}

export function formatConnectionLabel(c: DbConfig): string {
    const icon = DB_TYPE_ICONS[c.type] ?? '🗄️'
    const host = (c.uri && parseMongoUri(c.uri)?.hostname) || c.host
    return `${icon} ${c.name} (${host}:${c.database})`
}

export function assertValidDbName(name: string): void {
    const result = zodValidate(DbNameSchema, name)
    if (result) {
        throw new ValidationError(result)
    }
}

export function assertDifferentDbNames(currentName: string, newName: string): void {
    if (currentName === newName) {
        throw new ValidationError('New name must be different from the current name.')
    }
}

export function logError(message: string): void {
    log.error(message)
}

export function logSuccess(message: string): void {
    log.success(message)
}

export function logWarn(message: string): void {
    log.warn(message)
}

export function logInfo(message: string): void {
    log.info(message)
}

export function formatFileSize(bytes: number): string {
    const units = ['B', 'KB', 'MB', 'GB']
    let i = 0
    let size = bytes
    while (size >= 1024 && i < units.length - 1) {
        size /= 1024
        i++
    }
    return `${size.toFixed(i === 0 ? 0 : 1)} ${units[i]}`
}

export function formatRelativeTime(mtimeMs: number): string {
    const diffMs = Date.now() - mtimeMs
    const seconds = Math.floor(diffMs / 1000)
    const minutes = Math.floor(seconds / 60)
    const hours = Math.floor(minutes / 60)
    const days = Math.floor(hours / 24)

    if (days > 0) return `${days}d ago`
    if (hours > 0) return `${hours}h ago`
    if (minutes > 0) return `${minutes}m ago`
    return 'just now'
}

interface ParsedConnectionUrl {
    host: string
    port: number
    user: string
    password: string
    database: string
    ssl: boolean
}

export function parseConnectionUrl(url: string): ParsedConnectionUrl | null {
    try {
        const parsed = new URL(url)
        if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') return null

        return {
            host: parsed.hostname || 'localhost',
            port: Number(parsed.port) || 5432,
            user: decodeURIComponent(parsed.username) || 'postgres',
            password: decodeURIComponent(parsed.password) || '',
            database: parsed.pathname.replace(/^\//, '') || 'postgres',
            ssl: parsed.searchParams.get('sslmode') === 'require',
        }
    } catch {
        return null
    }
}

export function parseMongoUrl(url: string): ParsedConnectionUrl | null {
    try {
        const parsed = parseMongoUri(url)
        if (!parsed) return null
        if (parsed.protocol !== 'mongodb:' && parsed.protocol !== 'mongodb+srv:') return null

        return {
            host: parsed.hostname || 'localhost',
            port: Number(parsed.port) || 27017,
            user: decodeURIComponent(parsed.username) || '',
            password: decodeURIComponent(parsed.password) || '',
            database: parsed.pathname.replace(/^\//, '') || 'admin',
            ssl:
                parsed.searchParams.get('tls') === 'true' ||
                parsed.searchParams.get('ssl') === 'true',
        }
    } catch {
        return null
    }
}

export function parseMySQLUrl(url: string): ParsedConnectionUrl | null {
    try {
        const parsed = new URL(url)
        if (parsed.protocol !== 'mysql:' && parsed.protocol !== 'mariadb:') return null

        return {
            host: parsed.hostname || 'localhost',
            port: Number(parsed.port) || 3306,
            user: decodeURIComponent(parsed.username) || 'root',
            password: decodeURIComponent(parsed.password) || '',
            database: parsed.pathname.replace(/^\//, '') || 'mysql',
            ssl:
                parsed.searchParams.get('ssl-mode') === 'REQUIRED' ||
                parsed.searchParams.get('sslmode') === 'require',
        }
    } catch {
        return null
    }
}

export function parseMSSQLUrl(url: string): ParsedConnectionUrl | null {
    try {
        const parsed = new URL(url)
        if (parsed.protocol !== 'mssql:' && parsed.protocol !== 'sqlserver:') return null

        return {
            host: parsed.hostname || 'localhost',
            port: Number(parsed.port) || 1433,
            user: decodeURIComponent(parsed.username) || 'sa',
            password: decodeURIComponent(parsed.password) || '',
            database: parsed.pathname.replace(/^\//, '') || 'master',
            ssl:
                parsed.searchParams.get('encrypt') === 'true' ||
                parsed.searchParams.get('tls') === 'true',
        }
    } catch {
        return null
    }
}

export function localDateStamp(date = new Date()): string {
    const pad = (value: number): string => String(value).padStart(2, '0')
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function summarizeToolError(output: string): string | undefined {
    return output
        .split('\n')
        .map((line) => line.trim())
        .find((line) => line.length > 0 && !/warning/i.test(line))
}

// Resolves to null when the user presses Esc; the action keeps running unobserved.
export async function withCancellableSpinner<T>(
    startMessage: string,
    action: () => Promise<T>,
    successMessage: string,
    failureMessage: string,
): Promise<T | null> {
    const s = spinner()
    let stopListening: (() => void) | undefined
    const cancelled = new Promise<null>((resolve) => {
        stopListening = onKey(
            (key) => key.name === 'escape',
            () => resolve(null),
        )
    })

    s.start(`${startMessage} (Esc to cancel)`)
    try {
        const result = await withEscapeIgnored(() => Promise.race([action(), cancelled]))
        s.stop(result === null ? 'Cancelled.' : successMessage)
        return result
    } catch (error) {
        s.error(failureMessage)
        throw error
    } finally {
        stopListening?.()
    }
}

export async function withSpinner<T>(
    startMessage: string,
    action: () => Promise<T>,
    successMessage?: string,
    failureMessage?: string,
): Promise<T> {
    const s = spinner()
    s.start(startMessage)
    try {
        const result = await withEscapeIgnored(action)
        s.stop(successMessage || 'Done')
        return result
    } catch (error) {
        s.error(failureMessage || 'Operation failed')
        throw error
    }
}

export function formatElapsed(ms: number): string {
    if (ms < 1000) return `${ms}ms`
    const seconds = Math.floor(ms / 1000)
    if (seconds < 60) return `${seconds}s`
    const minutes = Math.floor(seconds / 60)
    const remSec = seconds % 60
    if (minutes < 60) return remSec > 0 ? `${minutes}m ${remSec}s` : `${minutes}m`
    const hours = Math.floor(minutes / 60)
    const remMin = minutes % 60
    return remMin > 0 ? `${hours}h ${remMin}m` : `${hours}h`
}

export async function withTimedSpinner<T>(
    startMessage: string,
    action: () => Promise<T>,
    successMessage?: string,
    failureMessage?: string,
): Promise<T> {
    const s = spinner({ indicator: 'timer' })
    s.start(startMessage)
    const start = Date.now()
    try {
        const result = await withEscapeIgnored(action)
        const elapsed = formatElapsed(Date.now() - start)
        s.stop(`${successMessage || 'Done'} (took ${elapsed})`)
        return result
    } catch (error) {
        const elapsed = formatElapsed(Date.now() - start)
        s.error(`${failureMessage || 'Operation failed'} (after ${elapsed})`)
        throw error
    }
}
