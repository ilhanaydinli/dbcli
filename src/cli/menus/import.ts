import { isCancel, select } from '@clack/prompts'
import { dirname } from 'path'

import { AdapterFactory } from '@/adapters/adapter-factory'
import {
    confirmGoBack,
    createDatabaseWizard,
    loadDatabases,
    pickConfig,
    selectPath,
    selectWithSearch,
} from '@/cli/prompts'
import { reportErrors } from '@/cli/report-errors'
import { runWizard } from '@/cli/wizard'
import { ConfigManager } from '@/core/config-manager'
import { withTimedSpinner } from '@/helpers/utils'
import type { DbConfig } from '@/interfaces'
import { DbType } from '@/interfaces'

const configManager = ConfigManager.getInstance()

const CREATE_NEW = '__create_new__'

const extensionsMap: Record<DbType, string[]> = {
    [DbType.Postgres]: ['.sql'],
    [DbType.MongoDB]: ['.archive'],
    [DbType.MySQL]: ['.sql'],
    [DbType.MariaDB]: ['.sql'],
    [DbType.MSSQL]: ['.sql'],
}

export async function showImportMenu(): Promise<void> {
    const draft: {
        config?: DbConfig
        targetDb?: string
        filePath?: string
        reset?: boolean
    } = {}

    await runWizard([
        async () => {
            const picked = await pickConfig(draft.config)
            if (!picked) return false
            draft.config = picked.config
            return picked.prompted ? true : 'skip'
        },
        async () => {
            const adapter = AdapterFactory.createAdapter(draft.config as DbConfig)
            const databases = await loadDatabases(adapter)
            if (!databases) return false

            while (true) {
                const target = await selectWithSearch<string>({
                    message: 'Select Target Database',
                    pinnedTop: [{ label: '+ Create New Database', value: CREATE_NEW }],
                    items: databases.map((db) => ({
                        label: db.name,
                        value: db.name,
                        hint: db.size,
                    })),
                    initialValue: draft.targetDb,
                })
                if (isCancel(target)) return false

                if (target !== CREATE_NEW) {
                    draft.targetDb = target as string
                    return true
                }

                const created = await createDatabaseWizard(adapter)
                if (created) {
                    draft.targetDb = created
                    return true
                }
            }
        },
        async () => {
            const allowedExtensions = extensionsMap[(draft.config as DbConfig).type] ?? []
            const fileChoice = await selectPath({
                message: 'Select file to import',
                mode: 'file',
                initialDir: draft.filePath
                    ? dirname(draft.filePath)
                    : (configManager.getPreference('lastDbDumpDir') ?? process.cwd()),
                extensions: allowedExtensions,
            })
            if (isCancel(fileChoice)) return false

            draft.filePath = fileChoice as string
            configManager.setPreference('lastDbDumpDir', dirname(draft.filePath))
            return true
        },
        async () => {
            const reset = await select({
                message: `Do you want to reset the database '${draft.targetDb}' before importing? (This will delete all existing data)`,
                options: [
                    { label: 'No, just import', value: false },
                    { label: 'Yes, reset database', value: true },
                ],
                initialValue: draft.reset ?? false,
            })
            if (isCancel(reset)) return false

            draft.reset = reset as boolean
            return true
        },
        async () => {
            const targetConfig = {
                ...(draft.config as DbConfig),
                database: draft.targetDb as string,
            }
            const imported = await reportErrors(async () => {
                await withTimedSpinner(
                    `Importing into '${targetConfig.database}'...`,
                    () =>
                        AdapterFactory.createAdapter(targetConfig).import(
                            draft.filePath as string,
                            { reset: draft.reset },
                        ),
                    'Import completed successfully!',
                    'Import failed.',
                )
                return true
            })
            return imported ?? !(await confirmGoBack())
        },
    ])
}
