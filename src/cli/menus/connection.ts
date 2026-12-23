import { confirm, isCancel, password, select, text } from '@clack/prompts'
import { randomUUID } from 'crypto'

import { AdapterFactory } from '@/adapters/adapter-factory'
import { detectMongoAuthSource } from '@/adapters/mongodb-adapter'
import { showConnectionActionMenu } from '@/cli/menus/connection-actions'
import { connectionFailure, selectWithSearch } from '@/cli/prompts'
import { reportErrors } from '@/cli/report-errors'
import { ConnectionMenuAction } from '@/cli/types'
import { runWizard, type WizardStepResult } from '@/cli/wizard'
import { ConfigManager } from '@/core/config-manager'
import { ConnectionError } from '@/errors'
import {
    formatConnectionLabel,
    logSuccess,
    logWarn,
    parseConnectionUrl,
    parseMongoUrl,
    parseMSSQLUrl,
    parseMySQLUrl,
    withCancellableSpinner,
} from '@/helpers/utils'
import type { DbConfig } from '@/interfaces'
import { DbType } from '@/interfaces'
import {
    ConnectionNameSchema,
    DatabaseSchema,
    HostSchema,
    MongoUriSchema,
    PortSchema,
    UsernameSchema,
    zodValidate,
} from '@/validations'

const configManager = ConfigManager.getInstance()

export async function showConnectionMenu(): Promise<void> {
    let lastSelected: string | undefined

    while (true) {
        const configs = configManager.getConfigs()

        const value = await selectWithSearch<string>({
            message: 'Manage Connections',
            pinnedTop: [
                { label: '+ Add Connection', value: ConnectionMenuAction.Add },
                {
                    label: '+ Add from URL',
                    value: ConnectionMenuAction.AddFromUrl,
                    hint: 'postgresql://, mongodb://, mysql://, mssql://',
                },
            ],
            items: configs.map((c) => ({
                label: formatConnectionLabel(c),
                value: c.id,
                hint: c.group,
            })),
            pinnedBottom: [{ label: '← Back', value: ConnectionMenuAction.Back }],
            initialValue: configs.some((c) => c.id === lastSelected) ? lastSelected : undefined,
        })

        if (isCancel(value) || value === ConnectionMenuAction.Back) return

        lastSelected = value as string
        if (value === ConnectionMenuAction.Add) {
            await reportErrors(() => addConnection())
        } else if (value === ConnectionMenuAction.AddFromUrl) {
            await reportErrors(addConnectionFromUrl)
        } else {
            const config = configManager.getConfig(value as string)
            if (config) await showConnectionActionMenu(config)
        }
    }
}

function draftFromUrl(url: string): Partial<DbConfig> | null {
    const mongo = parseMongoUrl(url)
    if (mongo) return { ...mongo, type: DbType.MongoDB, uri: url }

    const mysql = parseMySQLUrl(url)
    if (mysql) {
        return { ...mysql, type: url.startsWith('mariadb:') ? DbType.MariaDB : DbType.MySQL }
    }

    const mssql = parseMSSQLUrl(url)
    if (mssql) return { ...mssql, type: DbType.MSSQL }

    const postgres = parseConnectionUrl(url)
    return postgres && { ...postgres, type: DbType.Postgres }
}

async function addConnectionFromUrl(): Promise<void> {
    const draft: Partial<DbConfig> = {}
    let url: string | undefined

    await runWizard([
        async () => {
            const value = await text({
                message: 'Paste connection URL',
                placeholder:
                    'postgresql://..., mongodb://..., mysql://..., or mssql://user:password@host:1433/database',
                initialValue: url,
                validate: (value) => {
                    if (!value) return 'URL is required'
                    return draftFromUrl(value.trim()) ? undefined : 'Invalid connection URL'
                },
            })
            if (isCancel(value)) return false
            url = (value as string).trim()
            Object.assign(draft, { uri: undefined }, draftFromUrl(url))
            return true
        },
        () => askName(draft, draft.name ?? `${draft.database} @ ${draft.host}`),
        () => askGroup(draft),
        () => testAndSave(draft),
    ])
}

export async function addConnection(initialValues?: Partial<DbConfig>): Promise<void> {
    const draft: Partial<DbConfig> = { ...initialValues }

    await runWizard([
        () => askName(draft, draft.name),
        async () => {
            const type = await select({
                message: 'Database Type',
                initialValue: draft.type || DbType.Postgres,
                options: [
                    { label: 'PostgreSQL', value: DbType.Postgres },
                    { label: 'MySQL', value: DbType.MySQL },
                    { label: 'MariaDB', value: DbType.MariaDB },
                    { label: 'MongoDB', value: DbType.MongoDB },
                    { label: 'SQL Server (MSSQL)', value: DbType.MSSQL },
                ],
            })
            if (isCancel(type)) return false
            if (draft.type && draft.type !== type) {
                draft.port = undefined
                draft.database = undefined
                draft.user = undefined
                draft.uri = undefined
                draft.authSource = undefined
            }
            draft.type = type as DbType
            return true
        },
        () =>
            draft.type === DbType.MongoDB
                ? addMongoConnection(draft)
                : addSqlConnection(draft, sqlDefaults[draft.type as SqlDbType]),
    ])
}

type SqlDbType = Exclude<DbType, DbType.MongoDB>
type SqlDefaults = { port: number; database: string; user?: string }

const sqlDefaults: Record<SqlDbType, SqlDefaults> = {
    [DbType.Postgres]: { port: 5432, database: 'postgres', user: 'postgres' },
    [DbType.MySQL]: { port: 3306, database: 'mysql', user: 'root' },
    [DbType.MariaDB]: { port: 3306, database: 'mysql', user: 'root' },
    [DbType.MSSQL]: { port: 1433, database: 'master', user: 'sa' },
}

type TextField = 'name' | 'host' | 'database' | 'user' | 'authSource' | 'uri'

async function askText(
    draft: Partial<DbConfig>,
    field: TextField,
    options: Parameters<typeof text>[0],
): Promise<boolean> {
    const value = await text(options)
    if (isCancel(value)) return false
    draft[field] = value as string
    return true
}

async function askPort(draft: Partial<DbConfig>, initialValue: string): Promise<boolean> {
    const value = await text({
        message: 'Port',
        initialValue,
        validate: (value) => zodValidate(PortSchema, value),
    })
    if (isCancel(value)) return false
    draft.port = Number(value)
    return true
}

async function askPassword(draft: Partial<DbConfig>): Promise<boolean> {
    const value = await password({
        message: draft.password ? 'Password (leave empty to keep the current one)' : 'Password',
    })
    if (isCancel(value)) return false
    draft.password = (value as string) || draft.password || ''
    return true
}

async function askSsl(draft: Partial<DbConfig>, message: string): Promise<boolean> {
    const value = await confirm({ message, initialValue: draft.ssl ?? false })
    if (isCancel(value)) return false
    draft.ssl = value as boolean
    return true
}

async function askGroup(draft: Partial<DbConfig>): Promise<boolean> {
    const group = await selectGroup(draft.group)
    if (group === null) return false
    draft.group = group || undefined
    return true
}

function askName(draft: Partial<DbConfig>, initialValue?: string): Promise<boolean> {
    return askText(draft, 'name', {
        message: 'Connection Name (e.g. Local Postgres)',
        initialValue,
        validate: (value) => zodValidate(ConnectionNameSchema, value),
    })
}

function askHost(draft: Partial<DbConfig>): Promise<boolean> {
    return askText(draft, 'host', {
        message: 'Host',
        initialValue: draft.host || 'localhost',
        validate: (value) => zodValidate(HostSchema, value),
    })
}

function askDatabase(
    draft: Partial<DbConfig>,
    message: string,
    fallback: string,
): Promise<boolean> {
    return askText(draft, 'database', {
        message,
        initialValue: draft.database || fallback,
        validate: (value) => zodValidate(DatabaseSchema, value),
    })
}

function addSqlConnection(draft: Partial<DbConfig>, defaults: SqlDefaults): Promise<boolean> {
    return runWizard([
        () => askHost(draft),
        () => askPort(draft, String(draft.port || defaults.port)),
        () => askDatabase(draft, 'Maintenance Database', defaults.database),
        () =>
            askText(draft, 'user', {
                message: 'Username',
                initialValue: draft.user || defaults.user,
                validate: (value) => zodValidate(UsernameSchema, value),
            }),
        () => askPassword(draft),
        () => askSsl(draft, 'Use SSL?'),
        () => askGroup(draft),
        () => testAndSave(draft),
    ])
}

async function addMongoConnection(draft: Partial<DbConfig>): Promise<boolean> {
    let useUri = !!draft.uri

    return runWizard([
        async () => {
            const answer = await confirm({
                message: 'Connect using a URI?',
                initialValue: useUri,
            })
            if (isCancel(answer)) return false
            useUri = answer as boolean
            return true
        },
        () => (useUri ? addMongoConnectionFromUri(draft) : addMongoConnectionFromFields(draft)),
    ])
}

function addMongoConnectionFromUri(draft: Partial<DbConfig>): Promise<boolean> {
    return runWizard([
        async () => {
            const previousUri = draft.uri
            const answered = await askText(draft, 'uri', {
                message: 'MongoDB URI',
                placeholder: 'mongodb://user:password@host:27017/mydb',
                initialValue: draft.uri,
                validate: (value) =>
                    zodValidate(MongoUriSchema, value) ??
                    (parseMongoUrl(value as string) ? undefined : 'Invalid MongoDB URI'),
            })
            if (!answered) return false
            if (draft.uri === previousUri) return true

            const parsed = parseMongoUrl(draft.uri as string)
            Object.assign(draft, parsed, {
                password: parsed?.password || draft.password,
                authSource: undefined,
            })
            return true
        },
        () => askDatabase(draft, 'Default Database', 'admin'),
        () => askGroup(draft),
        () => testAndSave(draft),
    ])
}

function addMongoConnectionFromFields(draft: Partial<DbConfig>): Promise<boolean> {
    return runWizard([
        () => askHost(draft),
        () => askPort(draft, String(draft.port || 27017)),
        () => askDatabase(draft, 'Default Database', 'admin'),
        () =>
            askText(draft, 'user', {
                message: 'Username (leave empty if no auth)',
                initialValue: draft.user,
            }),
        async () => {
            if (draft.user) return askPassword(draft)
            draft.password = ''
            return 'skip'
        },
        async () => {
            if (!draft.user) {
                draft.authSource = undefined
                return 'skip'
            }
            return askText(draft, 'authSource', {
                message: 'Auth Source (leave empty to detect automatically)',
                placeholder: 'admin',
                initialValue: draft.authSource,
            })
        },
        () => askSsl(draft, 'Use TLS/SSL?'),
        () => askGroup(draft),
        () => testAndSave({ ...draft, uri: undefined }),
    ])
}

function buildConfig(draft: Partial<DbConfig>): DbConfig {
    return {
        id: draft.id || randomUUID(),
        name: draft.name as string,
        type: draft.type as DbType,
        host: draft.host || 'localhost',
        port: Number(draft.port),
        database: draft.database as string,
        user: draft.user || '',
        password: draft.password || '',
        ssl: draft.ssl ?? false,
        verbose: draft.verbose ?? configManager.getConfigs().some((c) => c.verbose),
        group: draft.group || undefined,
        uri: draft.uri || undefined,
        authSource: draft.authSource || undefined,
    }
}

async function withDetectedAuthSource(config: DbConfig): Promise<DbConfig> {
    if (config.type !== DbType.MongoDB) return config

    const authSource = await detectMongoAuthSource(config)
    return authSource ? { ...config, authSource } : config
}

async function testAndSave(draft: Partial<DbConfig>): Promise<WizardStepResult> {
    const config = buildConfig(draft)
    AdapterFactory.createAdapter(config)

    const verified = await reportErrors(() =>
        withCancellableSpinner(
            'Testing connection...',
            async () => {
                const resolved = await withDetectedAuthSource(config)
                const adapter = AdapterFactory.createAdapter(resolved)
                if (!(await adapter.testConnection())) {
                    throw new ConnectionError(connectionFailure(adapter))
                }
                return resolved
            },
            'Connection verified!',
            'Connection could not be verified.',
        ),
    )

    if (verified) {
        await configManager.addConfig(verified)
        const authNote = verified.authSource ? ` (auth source: '${verified.authSource}')` : ''
        logSuccess(`Connection '${verified.name}' saved${authNote}.`)
        return true
    }

    const next = await select({
        message: 'What would you like to do?',
        options: [
            { label: 'Edit the details', value: 'edit' },
            { label: 'Save anyway', value: 'save' },
            { label: 'Discard', value: 'discard' },
        ],
    })

    if (isCancel(next)) return false
    if (next === 'edit') return 'restart'

    if (next === 'save') {
        await configManager.addConfig(config)
        logSuccess(`Connection '${config.name}' saved (unverified).`)
    } else {
        logWarn('Changes discarded.')
    }
    return true
}

async function selectGroup(currentGroup?: string): Promise<string | null> {
    const existingGroups = new Set(configManager.getConfigs().map((c) => c.group))
    existingGroups.add(currentGroup)

    while (true) {
        const selected = await select({
            message: 'Connection Group',
            options: [
                { label: 'No Group', value: '' },
                ...[...existingGroups]
                    .filter((g): g is string => !!g)
                    .map((g) => ({ label: g, value: g })),
                { label: '+ Create New Group', value: '__new__' },
            ],
            initialValue: currentGroup || '',
        })

        if (isCancel(selected)) return null
        if (selected !== '__new__') return selected as string

        const groupName = await text({
            message: 'Enter group name (e.g. production, staging, dev)',
            validate: (value) => (value?.trim() ? undefined : 'Group name is required'),
        })
        if (!isCancel(groupName)) return (groupName as string).trim()
    }
}
