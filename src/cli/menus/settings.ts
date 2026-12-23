import { confirm, isCancel, note, password, select, text } from '@clack/prompts'
import { existsSync } from 'fs'
import { dirname, join } from 'path'

import { selectPath } from '@/cli/prompts'
import { reportErrors } from '@/cli/report-errors'
import { SettingsMenuAction } from '@/cli/types'
import { runWizard } from '@/cli/wizard'
import { ConfigManager } from '@/core/config-manager'
import { EncryptedFileError } from '@/helpers/crypto'
import { localDateStamp, logError, logSuccess, logWarn } from '@/helpers/utils'
import type { DbConfig } from '@/interfaces'
import { FilenameSchema, PasswordRequiredSchema, zodValidate } from '@/validations'

const configManager = ConfigManager.getInstance()

export async function showSettingsMenu(): Promise<void> {
    let lastAction: SettingsMenuAction = SettingsMenuAction.ToggleVerbose

    while (true) {
        const fastImportOn = configManager.getPreference('fastImport') ?? false
        const skipIdxOn = configManager.getPreference('skipIndexes') ?? false
        const verboseOn = configManager.getConfigs().some((c) => c.verbose)
        const verboseLabel = `Toggle Verbose Mode — currently ${verboseOn ? 'ON' : 'OFF'}`
        const fastLabel = `Toggle Fast Import Mode (LOCAL PostgreSQL only — dangerous) — currently ${fastImportOn ? 'ON' : 'OFF'}`
        const skipIdxLabel = `Toggle Skip Indexes (LOCAL PG + Fast Import Mode only) — currently ${skipIdxOn ? 'ON' : 'OFF'}`

        const action: SettingsMenuAction | symbol = await select({
            message: 'Settings',
            initialValue: lastAction,
            options: [
                { label: verboseLabel, value: SettingsMenuAction.ToggleVerbose },
                { label: fastLabel, value: SettingsMenuAction.ToggleFastImport },
                { label: skipIdxLabel, value: SettingsMenuAction.ToggleSkipIndexes },
                { label: 'Export Connections', value: SettingsMenuAction.ExportConfig },
                { label: 'Import Connections', value: SettingsMenuAction.ImportConfig },
                { label: '← Back', value: SettingsMenuAction.Back },
            ],
        })

        if (isCancel(action) || action === SettingsMenuAction.Back) return

        lastAction = action as SettingsMenuAction
        const handler = menuActions[lastAction]
        if (handler) await reportErrors(handler)
    }
}

const menuActions: Partial<Record<SettingsMenuAction, () => Promise<void>>> = {
    [SettingsMenuAction.ToggleVerbose]: handleToggleVerbose,
    [SettingsMenuAction.ToggleFastImport]: handleToggleFastImport,
    [SettingsMenuAction.ToggleSkipIndexes]: handleToggleSkipIndexes,
    [SettingsMenuAction.ExportConfig]: handleExportConfig,
    [SettingsMenuAction.ImportConfig]: handleImportConfig,
}

async function handleToggleVerbose(): Promise<void> {
    const configs = configManager.getConfigs()
    if (configs.length === 0) {
        logWarn('Add a connection first; verbose mode is stored per connection.')
        return
    }

    const verbose = !configs.some((c: DbConfig) => c.verbose)
    for (const c of configs) {
        await configManager.updateConfig({ ...c, verbose })
    }
    logSuccess(`Verbose mode turned ${verbose ? 'ON' : 'OFF'}.`)
}

async function handleToggleFastImport(): Promise<void> {
    const current = configManager.getPreference('fastImport') ?? false

    if (current) {
        const turnOff = await confirm({
            message: 'Fast Import Mode is currently ON. Turn it off?',
            initialValue: true,
        })
        if (isCancel(turnOff) || !turnOff) return
        configManager.setPreference('fastImport', false)
        logSuccess('Fast Import Mode turned OFF.')
        return
    }

    note(
        [
            'LOCAL PostgreSQL ONLY — does NOT work with Cloud SQL, RDS,',
            'Supabase, or any managed PG (ALTER SYSTEM is rejected there).',
            '',
            '  What changes during import:',
            '  ┌─────────────────────────────┬───────────┬───────────┐',
            '  │ Setting                     │ Normal    │ Fast Mode │',
            '  ├─────────────────────────────┼───────────┼───────────┤',
            '  │ fsync                       │ on        │ off       │',
            '  │ full_page_writes            │ on        │ off       │',
            '  │ wal_level                   │ replica   │ minimal   │',
            '  │ synchronous_commit          │ on        │ off       │',
            '  │ autovacuum                  │ on        │ off       │',
            '  │ max_wal_size                │ 1GB       │ 64GB      │',
            '  │ shared_buffers              │ default   │ RAM / 4   │',
            '  │ Import wrapped in 1 txn     │ no        │ yes       │',
            '  │ PG restarted (×2)           │ no        │ yes       │',
            '  └─────────────────────────────┴───────────┴───────────┘',
            '',
            '  ⚠ Crash during import → corrupt DB.',
            '  ⚠ Use only on local dev / throwaway databases.',
        ].join('\n'),
        '⚠⚠  Fast Import Mode (LOCAL ONLY)',
    )

    const enable = await confirm({
        message: 'Enable Fast Import Mode?',
        initialValue: false,
    })
    if (isCancel(enable) || !enable) {
        logWarn('Fast Import Mode left OFF.')
        return
    }

    configManager.setPreference('fastImport', true)
    logSuccess('Fast Import Mode is now ON.')
}

async function handleToggleSkipIndexes(): Promise<void> {
    const current = configManager.getPreference('skipIndexes') ?? false

    if (current) {
        const turnOff = await confirm({
            message: 'Skip Indexes is currently ON. Turn it off?',
            initialValue: true,
        })
        if (isCancel(turnOff) || !turnOff) return
        configManager.setPreference('skipIndexes', false)
        logSuccess('Skip Indexes turned OFF.')
        return
    }

    note(
        [
            'LOCAL PostgreSQL ONLY — requires Fast Import Mode ON to take effect.',
            '',
            '  What changes during import:',
            '  ┌─────────────────────────────┬───────────┬──────────────┐',
            '  │ Setting                     │ Normal    │ Skip Indexes │',
            '  ├─────────────────────────────┼───────────┼──────────────┤',
            '  │ Secondary CREATE INDEX      │ imported  │ skipped      │',
            '  │ PRIMARY KEY index           │ imported  │ imported     │',
            '  │ UNIQUE index                │ imported  │ imported     │',
            '  │ Query performance after     │ normal    │ seq scans    │',
            '  │ Import time saving          │ –         │ ~45%         │',
            '  └─────────────────────────────┴───────────┴──────────────┘',
            '',
            '  ⚠ Rebuild indexes manually after import if needed.',
        ].join('\n'),
        '⚠  Skip Indexes (LOCAL ONLY)',
    )

    const enable = await confirm({
        message: 'Enable Skip Indexes?',
        initialValue: false,
    })
    if (isCancel(enable) || !enable) {
        logWarn('Skip Indexes left OFF.')
        return
    }

    configManager.setPreference('skipIndexes', true)
    logSuccess('Skip Indexes is now ON.')
}

async function handleExportConfig(): Promise<void> {
    const configs = configManager.getConfigs()
    if (configs.length === 0) {
        logWarn('No connections to export.')
        return
    }

    const draft: { outDir?: string; encrypt?: boolean; password?: string; includePlain?: boolean } =
        {}

    await runWizard([
        async () => {
            const dirChoice = await selectPath({
                message: 'Select output directory',
                mode: 'directory',
                initialDir:
                    draft.outDir ??
                    configManager.getPreference('lastConnectionConfigDir') ??
                    process.cwd(),
            })
            if (isCancel(dirChoice)) return false
            draft.outDir = dirChoice as string
            configManager.setPreference('lastConnectionConfigDir', draft.outDir)
            return true
        },
        async () => {
            const encrypt = await confirm({
                message: 'Encrypt this export with a password?',
                initialValue: draft.encrypt ?? true,
            })
            if (isCancel(encrypt)) return false
            draft.encrypt = encrypt as boolean
            return true
        },
        async () => {
            if (draft.encrypt) {
                const pass = await password({
                    message: 'Enter encryption password',
                    validate: (value) => zodValidate(PasswordRequiredSchema, value),
                })
                if (isCancel(pass)) return false
                draft.password = pass as string
                return true
            }

            const includePlain = await confirm({
                message: 'Include database passwords in plain text? (NOT RECOMMENDED)',
                initialValue: false,
            })
            if (isCancel(includePlain)) return false
            draft.password = undefined
            draft.includePlain = includePlain as boolean
            return true
        },
        async () => {
            const filename = await text({
                message: 'Export filename',
                initialValue: `db-cli-connections-${localDateStamp()}.json`,
                validate: (value) => zodValidate(FilenameSchema, value),
            })
            if (isCancel(filename)) return false

            const fullPath = join(draft.outDir as string, filename as string)
            const finalPath = draft.encrypt ? ensureEncExtension(fullPath) : fullPath

            if (existsSync(finalPath)) {
                const overwrite = await confirm({
                    message: `File '${finalPath}' already exists. Overwrite?`,
                    initialValue: false,
                })
                if (isCancel(overwrite) || !overwrite) {
                    logWarn('Export cancelled.')
                    return true
                }
            }

            configManager.exportToFile(finalPath, draft.password, draft.includePlain)
            logExportSuccess(configs.length, finalPath, draft)
            return true
        },
    ])
}

async function handleImportConfig(): Promise<void> {
    const fileChoice = await selectPath({
        message: 'Select config file to import',
        mode: 'file',
        initialDir: configManager.getPreference('lastConnectionConfigDir') ?? process.cwd(),
        extensions: ['.json', '.enc'],
    })
    if (isCancel(fileChoice)) return
    const filePath = fileChoice as string
    configManager.setPreference('lastConnectionConfigDir', dirname(filePath))

    try {
        const imported = await configManager.importFromFile(filePath)
        logImportSuccess(imported)
    } catch (error) {
        if (isEncryptedError(error)) {
            await handleEncryptedImport(filePath)
        } else {
            logError(`Import failed: ${(error as Error).message}`)
        }
    }
}

function ensureEncExtension(path: string): string {
    return path.endsWith('.enc') ? path : `${path}.enc`
}

function logExportSuccess(
    count: number,
    path: string,
    settings: { encrypt?: boolean; includePlain?: boolean },
): void {
    if (settings.encrypt) {
        logSuccess(`Exported ${count} connection(s) (ENCRYPTED) to ${path}`)
    } else {
        const label = settings.includePlain ? 'UNSAFE' : 'SAFE'
        logSuccess(`Exported ${count} connection(s) (${label}) to ${path}`)
    }
}

function logImportSuccess(imported: number) {
    if (imported > 0) {
        logSuccess(`Imported ${imported} new connection(s).`)
        logWarn('Remember to update passwords for imported connections.')
    } else {
        logWarn('No new connections to import (all already exist).')
    }
}

function isEncryptedError(error: unknown): boolean {
    return error instanceof EncryptedFileError || (error as Error).name === 'EncryptedFileError'
}

async function handleEncryptedImport(filePath: string): Promise<void> {
    while (true) {
        const pass = await password({
            message: 'File is encrypted. Enter password:',
            validate: (value) => zodValidate(PasswordRequiredSchema, value),
        })
        if (isCancel(pass)) return

        try {
            const imported = await configManager.importFromFile(filePath, pass as string)
            logSuccess(`Imported ${imported} new connection(s) (Decrypted).`)
            return
        } catch {
            logError('Import failed: Invalid password or corrupted file. Try again or press Esc.')
        }
    }
}
