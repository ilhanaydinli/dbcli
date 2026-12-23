import { autocomplete, confirm, isCancel, type Option, text } from '@clack/prompts'
import { existsSync, readdirSync, statSync } from 'fs'
import { readdir, stat } from 'fs/promises'
import { homedir } from 'os'
import { basename, dirname, join, resolve } from 'path'

import { reportErrors } from '@/cli/report-errors'
import { LocaleMenuAction } from '@/cli/types'
import { runWizard } from '@/cli/wizard'
import { ConfigManager } from '@/core/config-manager'
import { ConfigError, ConnectionError } from '@/errors'
import {
    formatConnectionLabel,
    formatFileSize,
    formatRelativeTime,
    logInfo,
    logSuccess,
    logWarn,
    withCancellableSpinner,
    withSpinner,
} from '@/helpers/utils'
import type { DatabaseAdapter, DatabaseInfo, DbConfig } from '@/interfaces'
import { DbNameSchema, zodValidate } from '@/validations'

const configManager = ConfigManager.getInstance()

type Primitive = string | boolean | number

type SelectSearchOption<T extends Primitive> = { label: string; value: T; hint?: string }

type SelectSearchOptions<T extends Primitive> = {
    message: string
    items: SelectSearchOption<T>[]
    pinnedTop?: SelectSearchOption<T>[]
    pinnedBottom?: SelectSearchOption<T>[]
    initialValue?: T
    placeholder?: string
    maxItems?: number
}

export function selectWithSearch<T extends Primitive>(
    opts: SelectSearchOptions<T>,
): Promise<T | symbol> {
    const pinnedTop = opts.pinnedTop ?? []
    const pinnedBottom = opts.pinnedBottom ?? []
    const pinnedValues = new Set<unknown>([
        ...pinnedTop.map((o) => o.value),
        ...pinnedBottom.map((o) => o.value),
    ])

    const matches = (search: string, option: Option<T>): boolean => {
        const term = search.toLowerCase()
        return [option.label, option.hint, option.value].some((field) =>
            String(field ?? '')
                .toLowerCase()
                .includes(term),
        )
    }

    return autocomplete<T>({
        message: opts.message,
        options: [...pinnedTop, ...opts.items, ...pinnedBottom] as Option<T>[],
        initialValue: opts.initialValue,
        placeholder: opts.placeholder ?? 'Type to search...',
        maxItems: opts.maxItems ?? 10,
        filter: (search, option) => {
            if (!pinnedValues.has(option.value)) return matches(search, option)
            return !opts.items.some((item) => matches(search, item as Option<T>))
        },
    })
}

function ensureConnectionsExist(): DbConfig[] {
    const configs = configManager.getConfigs()
    if (configs.length === 0) {
        throw new ConfigError('No saved database connections found. Please add one first.')
    }
    return configs
}

export async function pickConfig(
    current?: DbConfig,
): Promise<{ config: DbConfig; prompted: boolean } | null> {
    const configs = ensureConnectionsExist()

    if (configs.length === 1) {
        const config = configs[0] as DbConfig
        if (!current) logInfo(`Using default connection: ${formatConnectionLabel(config)}`)
        return { config, prompted: false }
    }

    const id = await selectWithSearch<string>({
        message: 'Select Database Connection',
        items: configs.map((c: DbConfig) => ({
            label: formatConnectionLabel(c),
            value: c.id,
            hint: c.group,
        })),
        initialValue: current?.id,
    })

    if (isCancel(id)) return null

    const config = configManager.getConfig(id as string)
    if (!config) {
        throw new ConfigError('Selected connection no longer exists.')
    }

    return { config, prompted: true }
}

export async function loadDatabases(adapter: DatabaseAdapter): Promise<DatabaseInfo[] | null> {
    const databases = await reportErrors(() =>
        withCancellableSpinner(
            'Connecting and fetching databases...',
            async () => {
                if (!(await adapter.testConnection())) {
                    throw new ConnectionError(connectionFailure(adapter))
                }
                return adapter.listDatabases()
            },
            'Databases fetched.',
            'Failed to fetch databases.',
        ),
    )
    return databases ?? null
}

export function connectionFailure(adapter: DatabaseAdapter): string {
    return `Connection failed: ${adapter.connectionError ?? 'please check your credentials.'}`
}

export async function createDatabaseWizard(adapter: DatabaseAdapter): Promise<string | null> {
    const draft: { name?: string; locale?: string; serverDefault?: string } = {}

    const completed = await runWizard([
        async () => {
            const name = await text({
                message: 'Enter new database name',
                initialValue: draft.name,
                validate: (value) => zodValidate(DbNameSchema, value),
            })
            if (isCancel(name)) return false
            draft.name = name as string
            return true
        },
        async () => {
            const result = await selectLocale(adapter)
            if (!result) return false
            draft.locale = result.locale
            draft.serverDefault = result.serverDefault
            return true
        },
        async () => {
            const created = await reportErrors(async () => {
                await adapter.createDatabase(draft.name as string, { locale: draft.locale })
                return true
            })
            if (!created) return 'restart'

            const locale = draft.locale || draft.serverDefault
            logSuccess(
                `Database '${draft.name}' created${locale ? ` with locale '${locale}'` : ''}.`,
            )
            return true
        },
    ])

    return completed ? (draft.name as string) : null
}

export async function confirmGoBack(): Promise<boolean> {
    const goBack = await confirm({ message: 'Go back and change something?' })
    return !isCancel(goBack) && goBack
}

export function expandTilde(path: string): string {
    if (path === '~') return homedir()
    if (path.startsWith('~/')) return join(homedir(), path.slice(2))
    return path
}

type PathEntry = { name: string; path: string; isDir: boolean; size: number; mtimeMs: number }

export async function listEntries(
    dir: string,
    opts: { mode: 'file' | 'directory'; extensions?: string[] },
): Promise<PathEntry[]> {
    const names = await readdir(dir)
    const entries = await Promise.all(
        names.map(async (name) => {
            try {
                const fullPath = join(dir, name)
                const st = await stat(fullPath)
                return {
                    name,
                    path: fullPath,
                    isDir: st.isDirectory(),
                    size: st.size,
                    mtimeMs: st.mtimeMs,
                }
            } catch {
                return null
            }
        }),
    )

    const filtered = entries.filter((e): e is PathEntry => e !== null && !e.name.startsWith('.'))
    const dirs = filtered.filter((e) => e.isDir).sort((a, b) => a.name.localeCompare(b.name))

    if (opts.mode === 'directory') return dirs

    const exts = opts.extensions ?? []
    const files = filtered
        .filter((e) => !e.isDir && (exts.length === 0 || exts.some((ext) => e.name.endsWith(ext))))
        .sort((a, b) => b.mtimeMs - a.mtimeMs)

    return [...dirs, ...files]
}

const DIR_CACHE_TTL_MS = 5000
const dirCache = new Map<string, { entries: PathEntry[]; expiresAt: number }>()

function readDirCached(dir: string): PathEntry[] {
    const now = Date.now()
    const cached = dirCache.get(dir)
    if (cached && cached.expiresAt > now) {
        return cached.entries
    }

    const names = readdirSync(dir)
    const entries: PathEntry[] = []
    for (const name of names) {
        if (name.startsWith('.')) continue
        try {
            const fullPath = join(dir, name)
            const st = statSync(fullPath)
            entries.push({
                name,
                path: fullPath,
                isDir: st.isDirectory(),
                size: st.size,
                mtimeMs: st.mtimeMs,
            })
        } catch {
            continue
        }
    }

    dirCache.set(dir, { entries, expiresAt: now + DIR_CACHE_TTL_MS })
    return entries
}

function listEntriesSync(
    dir: string,
    opts: { mode: 'file' | 'directory'; extensions?: string[] },
): PathEntry[] {
    const all = readDirCached(dir)
    const dirs = all.filter((e) => e.isDir).sort((a, b) => a.name.localeCompare(b.name))
    if (opts.mode === 'directory') return dirs

    const exts = opts.extensions ?? []
    const files = all
        .filter((e) => !e.isDir && (exts.length === 0 || exts.some((ext) => e.name.endsWith(ext))))
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
    return [...dirs, ...files]
}

export function parseInputPath(input: string, baseDir: string): { dir: string; prefix: string } {
    const expanded = expandTilde(input)
    if (!expanded) return { dir: baseDir, prefix: '' }
    const isDirInput = expanded.endsWith('/')
    const resolved = resolve(baseDir, expanded)
    if (isDirInput) {
        return { dir: resolved, prefix: '' }
    }
    return { dir: dirname(resolved), prefix: basename(resolved) }
}

async function manualPathEntry(opts: {
    mode: 'file' | 'directory'
    initialDir: string
    extensions?: string[]
}): Promise<string | symbol> {
    let baseDir = opts.initialDir
    let initialUserInput = baseDir.endsWith('/') ? baseDir : `${baseDir}/`
    let typedPath = initialUserInput

    while (true) {
        const result = await autocomplete<string>({
            message: 'Type path (suggestions update as you type)',
            initialUserInput,
            placeholder: baseDir,
            options: function () {
                typedPath = this.userInput
                const { dir } = parseInputPath(this.userInput, baseDir)
                let entries: PathEntry[]
                try {
                    entries = listEntriesSync(dir, {
                        mode: opts.mode,
                        extensions: opts.extensions,
                    })
                } catch {
                    return []
                }
                const options: Option<string>[] = []
                const wantsThisDir =
                    opts.mode === 'directory' &&
                    (this.userInput === '' || this.userInput.endsWith('/'))
                if (wantsThisDir && existsSync(dir) && statSync(dir).isDirectory()) {
                    options.push({
                        label: '✓ Use this directory',
                        value: dir,
                        hint: dir,
                    })
                }
                for (const e of entries) {
                    options.push({
                        label: e.isDir ? `${e.name}/` : e.name,
                        value: e.path,
                        hint: e.isDir
                            ? ''
                            : `${formatFileSize(e.size)} - ${formatRelativeTime(e.mtimeMs)}`,
                    })
                }
                return options
            },
            filter: (search, opt) => {
                const { dir, prefix } = parseInputPath(search, baseDir)
                if (opt.value === dir) return true
                if (!prefix) return true
                return String(opt.label ?? '')
                    .toLowerCase()
                    .startsWith(prefix.toLowerCase())
            },
        })

        if (isCancel(result)) return result

        const path = (result as string | undefined) ?? resolve(baseDir, expandTilde(typedPath))
        const isDirectory = existsSync(path) ? statSync(path).isDirectory() : undefined

        if (isDirectory === undefined || (!isDirectory && opts.mode === 'directory')) {
            const kind = opts.mode === 'directory' ? 'directory' : 'file'
            logWarn(`No such ${kind}: ${path}`)
            initialUserInput = typedPath
            continue
        }

        if (isDirectory && opts.mode === 'file') {
            baseDir = path
            initialUserInput = `${path}/`
            continue
        }

        return path
    }
}

const PATH_USE_DIR = '__use_dir__'
const PATH_MANUAL = '__manual__'
const PATH_PARENT = '__parent__'

type SelectPathOptions = {
    message: string
    mode: 'file' | 'directory'
    initialDir: string
    extensions?: string[]
}

export async function selectPath(opts: SelectPathOptions): Promise<string | symbol> {
    let currentDir = resolve(expandTilde(opts.initialDir))
    if (!existsSync(currentDir) || !statSync(currentDir).isDirectory()) {
        currentDir = process.cwd()
    }

    while (true) {
        let entries: PathEntry[]
        try {
            entries = await listEntries(currentDir, {
                mode: opts.mode,
                extensions: opts.extensions,
            })
        } catch (e) {
            const parent = dirname(currentDir)
            if (parent === currentDir) {
                throw new Error(`Cannot read root directory ${currentDir}`, { cause: e })
            }
            logWarn(`Cannot read ${currentDir}: ${(e as Error).message}`)
            currentDir = parent
            continue
        }

        const pinnedTop: SelectSearchOption<string>[] = []
        if (opts.mode === 'directory') {
            pinnedTop.push({
                label: '✓ Use this directory',
                value: PATH_USE_DIR,
                hint: currentDir,
            })
        }
        pinnedTop.push({ label: '✏ Enter path manually...', value: PATH_MANUAL })
        const parent = dirname(currentDir)
        if (parent !== currentDir) {
            pinnedTop.push({ label: '[..] Parent directory', value: PATH_PARENT, hint: parent })
        }

        const items: SelectSearchOption<string>[] = entries.map((e) => ({
            label: e.isDir ? `${e.name}/` : e.name,
            value: e.path,
            hint: e.isDir ? '' : `${formatFileSize(e.size)} - ${formatRelativeTime(e.mtimeMs)}`,
        }))

        const newestFile = entries.find((e) => !e.isDir)
        const emptyNote =
            opts.mode === 'file' && !newestFile && opts.extensions?.length
                ? ` (no ${opts.extensions.join('/')} files here)`
                : ''

        const choice = await selectWithSearch<string>({
            message: `${opts.message} — ${currentDir}${emptyNote}`,
            pinnedTop,
            items,
            initialValue: newestFile?.path,
        })

        if (isCancel(choice)) return choice

        if (choice === PATH_USE_DIR) return currentDir

        if (choice === PATH_PARENT) {
            currentDir = parent
            continue
        }

        if (choice === PATH_MANUAL) {
            const manual = await manualPathEntry({
                mode: opts.mode,
                initialDir: currentDir,
                extensions: opts.extensions,
            })
            if (isCancel(manual)) continue
            const path = manual as string
            const st = statSync(path)
            if (st.isDirectory()) {
                if (opts.mode === 'directory') return path
                currentDir = path
                continue
            }
            return path
        }

        const st = statSync(choice as string)
        if (st.isDirectory()) {
            currentDir = choice as string
            continue
        }
        return choice as string
    }
}

async function selectLocale(
    adapter: DatabaseAdapter,
): Promise<{ locale: string | undefined; serverDefault: string } | null> {
    const localeResult = await withSpinner(
        'Fetching available locales...',
        () => adapter.getLocales(),
        'Locales fetched.',
        'Failed to fetch locales.',
    )

    const locales = localeResult.locales
    const serverDefault = localeResult.default

    if (locales.length === 0) {
        return { locale: undefined, serverDefault }
    }

    const selection = await selectWithSearch<string>({
        message: 'Select Database Locale (Encoding: UTF8)',
        pinnedTop: [
            {
                label: `Default (Server: ${serverDefault})`,
                value: LocaleMenuAction.Default,
            },
        ],
        items: locales.map((l) => ({ label: l, value: l })),
        initialValue: LocaleMenuAction.Default,
    })

    if (isCancel(selection)) return null

    const locale = selection === LocaleMenuAction.Default ? undefined : (selection as string)
    return { locale, serverDefault }
}
