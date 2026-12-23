import { isCancel } from '@clack/prompts'

import { AdapterFactory } from '@/adapters/adapter-factory'
import { showDatabaseActionMenu } from '@/cli/menus/database-actions'
import { createDatabaseWizard, loadDatabases, pickConfig, selectWithSearch } from '@/cli/prompts'
import { DatabaseAction } from '@/cli/types'
import type { DbConfig } from '@/interfaces'

export async function showDatabaseMenu(): Promise<void> {
    let current: DbConfig | undefined

    while (true) {
        const picked = await pickConfig(current)
        if (!picked) return

        current = picked.config
        await manageDatabases(current)
        if (!picked.prompted) return
    }
}

async function manageDatabases(config: DbConfig): Promise<void> {
    const adapter = AdapterFactory.createAdapter(config)
    let lastSelected: string | undefined

    while (true) {
        const databases = await loadDatabases(adapter)
        if (!databases) return

        const value = await selectWithSearch<string>({
            message: `Manage Databases @ ${config.name}`,
            pinnedTop: [{ label: '+ Create New Database', value: DatabaseAction.Create }],
            items: databases.map((db) => ({
                label: db.name,
                value: db.name,
                hint: db.size,
            })),
            pinnedBottom: [{ label: '← Back', value: DatabaseAction.Back }],
            initialValue: databases.some((db) => db.name === lastSelected)
                ? lastSelected
                : undefined,
        })

        if (isCancel(value) || value === DatabaseAction.Back) return

        lastSelected =
            value === DatabaseAction.Create
                ? ((await createDatabaseWizard(adapter)) ?? lastSelected)
                : await showDatabaseActionMenu(adapter, value as string)
    }
}
