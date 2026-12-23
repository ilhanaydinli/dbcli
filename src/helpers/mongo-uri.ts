import { ValidationError } from '@/errors'
import type { DbConfig } from '@/interfaces'

const AUTH_SOURCE_PARAM = 'authSource'

function buildCredentials(config: DbConfig): string {
    if (!config.user) return ''
    const user = encodeURIComponent(config.user)
    const pass = config.password ? `:${encodeURIComponent(config.password)}` : ''
    return `${user}${pass}@`
}

function buildQuery(config: DbConfig): string {
    const params = new URLSearchParams()
    if (config.ssl) params.set('tls', 'true')
    if (config.authSource) params.set(AUTH_SOURCE_PARAM, config.authSource)
    const query = params.toString()
    return query ? `?${query}` : ''
}

const HOSTS_PATTERN = /^(mongodb:\/\/(?:[^@/]*@)?[^,/?]+)((?:,[^,/?]+)+)/

// URL cannot represent replica set uris (host1,host2), so only the first host is parsed.
export function parseMongoUri(uri: string): URL | null {
    try {
        return new URL(uri.replace(HOSTS_PATTERN, '$1'))
    } catch {
        return null
    }
}

function serializeUri(url: URL, originalUri: string): string {
    const extraHosts = originalUri.match(HOSTS_PATTERN)?.[2] ?? ''
    return url
        .toString()
        .replace(/^mongodb:\/\/(?:[^@/]*@)?[^/?]+/, (prefix) => `${prefix}${extraHosts}`)
}

export function setMongoUriPassword(uri: string, password: string): string {
    const url = parseMongoUri(uri)
    if (!url?.username) return uri
    url.password = encodeURIComponent(password)
    return serializeUri(url, uri)
}

function rewriteUri(uri: string, authSource: string | undefined, dbName?: string): string {
    const url = parseMongoUri(uri)
    if (!url) {
        if (dbName) throw new ValidationError('MongoDB URI could not be parsed.')
        return uri
    }

    if (dbName !== undefined) url.pathname = `/${dbName}`
    if (authSource && !url.searchParams.has(AUTH_SOURCE_PARAM)) {
        url.searchParams.set(AUTH_SOURCE_PARAM, authSource)
    }
    return serializeUri(url, uri)
}

export function buildMongoUri(config: DbConfig, dbName?: string): string {
    if (config.uri) {
        if (!dbName && !config.authSource) return config.uri
        return rewriteUri(config.uri, config.authSource, dbName)
    }

    const database = dbName || config.database || 'admin'
    return `mongodb://${buildCredentials(config)}${config.host}:${config.port}/${database}${buildQuery(config)}`
}

export function buildMongoHostUri(config: DbConfig): string {
    if (config.uri) return rewriteUri(config.uri, config.authSource, '')

    return `mongodb://${buildCredentials(config)}${config.host}:${config.port}/${buildQuery(config)}`
}
