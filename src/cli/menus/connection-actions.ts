import { confirm, isCancel, password, select } from '@clack/prompts'

import { addConnection } from '@/cli/menus/connection'
import { reportErrors } from '@/cli/report-errors'
import { ConnectionItemAction } from '@/cli/types'
import { ConfigManager } from '@/core/config-manager'
import { KeychainHelper } from '@/helpers/keychain'
import { setMongoUriPassword } from '@/helpers/mongo-uri'
import { formatConnectionLabel, logSuccess } from '@/helpers/utils'
import type { DbConfig } from '@/interfaces'

const configManager = ConfigManager.getInstance()

type ActionHandler = (config: DbConfig) => Promise<void>

export async function showConnectionActionMenu(config: DbConfig): Promise<void> {
    let current: DbConfig | undefined = config

    while (current) {
        const action = await select({
            message: `Action for connection: ${formatConnectionLabel(current)}`,
            options: [
                { label: 'Edit Connection', value: ConnectionItemAction.Edit },
                { label: 'Update Password', value: ConnectionItemAction.UpdatePassword },
                { label: 'Remove Connection', value: ConnectionItemAction.Remove },
                { label: '← Back', value: ConnectionItemAction.Back },
            ],
        })

        if (isCancel(action) || action === ConnectionItemAction.Back) return

        const handler = actions[action as ConnectionItemAction]
        const target = current
        if (handler) await reportErrors(() => handler(target))

        current = configManager.getConfig(config.id)
    }
}

const actions: Partial<Record<ConnectionItemAction, ActionHandler>> = {
    [ConnectionItemAction.Edit]: editConnection,
    [ConnectionItemAction.UpdatePassword]: updatePassword,
    [ConnectionItemAction.Remove]: removeConnection,
}

async function editConnection(config: DbConfig): Promise<void> {
    await addConnection(config)
}

async function updatePassword(config: DbConfig): Promise<void> {
    const pw = await password({
        message: `New password for '${config.name}'`,
    })

    if (isCancel(pw)) return

    const newPassword = (pw as string) || ''
    if (!newPassword) {
        const clear = await confirm({
            message: `No password entered. Remove the saved password of '${config.name}'?`,
            initialValue: false,
        })
        if (isCancel(clear) || !clear) return
    }

    await configManager.updateConfig({
        ...config,
        password: newPassword,
        uri: config.uri && setMongoUriPassword(config.uri, newPassword),
    })
    if (!newPassword) await KeychainHelper.deletePassword(config.id)
    logSuccess(`Password ${newPassword ? 'updated' : 'removed'} for '${config.name}'.`)
}

async function removeConnection(config: DbConfig): Promise<void> {
    const shouldRemove = await confirm({
        message: `Remove connection '${config.name}'?`,
        initialValue: false,
    })

    if (isCancel(shouldRemove) || !shouldRemove) return

    await configManager.removeConfig(config.id)
    logSuccess(`Connection '${config.name}' removed.`)
}
