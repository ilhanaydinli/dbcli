import { confirm, intro, isCancel, select } from '@clack/prompts'

import { showBanner } from '@/cli/banner'
import { addConnection, showConnectionMenu } from '@/cli/menus/connection'
import { showDatabaseMenu } from '@/cli/menus/database'
import { showExportMenu } from '@/cli/menus/export'
import { showImportMenu } from '@/cli/menus/import'
import { showSettingsMenu } from '@/cli/menus/settings'
import { reportErrors } from '@/cli/report-errors'
import { MainMenuAction } from '@/cli/types'
import { ConfigManager } from '@/core/config-manager'
import { withEscapeIgnored } from '@/helpers/keyboard'

import pkg from '../../package.json'

export class App {
    async run(afterIntro?: () => void): Promise<void> {
        console.clear()

        await ConfigManager.getInstance().init()

        const title = (await showBanner()) ? '' : 'DB CLI Manager · '
        intro(`${title}v${pkg.version} · Esc: back · Ctrl+C: exit`)

        afterIntro?.()

        let lastAction: MainMenuAction = MainMenuAction.Import

        while (true) {
            const value = await withEscapeIgnored(() =>
                select({
                    message: 'Main Menu',
                    initialValue: lastAction,
                    options: [
                        {
                            label: 'Import Database',
                            value: MainMenuAction.Import,
                            hint: 'Import a SQL file to a database',
                        },
                        {
                            label: 'Export Database',
                            value: MainMenuAction.Export,
                            hint: 'Export a database to a SQL file',
                        },
                        {
                            label: 'Manage Databases',
                            value: MainMenuAction.ManageDbs,
                            hint: 'Create/Clone/Rename/Delete databases',
                        },
                        {
                            label: 'Manage Connections',
                            value: MainMenuAction.Manage,
                            hint: 'Add/Edit/Remove connections',
                        },
                        {
                            label: 'Settings',
                            value: MainMenuAction.Settings,
                            hint: 'Export/Import connection configs',
                        },
                        { label: 'Exit', value: MainMenuAction.Exit },
                    ],
                }),
            )

            if (isCancel(value) || value === MainMenuAction.Exit) {
                return
            }

            lastAction = value
            const handler = menuActions[value]
            if (handler) await reportErrors(handler)
        }
    }
}

function requiresConnection(handler: () => Promise<void>): () => Promise<void> {
    return async () => {
        const configManager = ConfigManager.getInstance()

        if (configManager.getConfigs().length === 0) {
            const add = await confirm({ message: 'No saved connections yet. Add one now?' })
            if (isCancel(add) || !add) return

            await addConnection()
            if (configManager.getConfigs().length === 0) return
        }

        await handler()
    }
}

const menuActions: Partial<Record<MainMenuAction, () => Promise<void>>> = {
    [MainMenuAction.Import]: requiresConnection(showImportMenu),
    [MainMenuAction.Export]: requiresConnection(showExportMenu),
    [MainMenuAction.ManageDbs]: requiresConnection(showDatabaseMenu),
    [MainMenuAction.Manage]: showConnectionMenu,
    [MainMenuAction.Settings]: showSettingsMenu,
}
