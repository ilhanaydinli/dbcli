import { confirm, isCancel, select, text } from '@clack/prompts'

import { reportErrors } from '@/cli/report-errors'
import { DatabaseItemAction } from '@/cli/types'
import { withSpinner } from '@/helpers/utils'
import type { DatabaseAdapter } from '@/interfaces'
import { DbNameSchema, zodValidate } from '@/validations'

type ActionContext = { adapter: DatabaseAdapter; dbName: string }
type ActionOutcome = { focus: string } | 'stay'
type ActionHandler = (ctx: ActionContext) => Promise<ActionOutcome>

export async function showDatabaseActionMenu(
    adapter: DatabaseAdapter,
    dbName: string,
): Promise<string> {
    while (true) {
        const action = await select({
            message: `Action for database: ${dbName}`,
            options: [
                { label: 'Clone Database', value: DatabaseItemAction.Clone },
                { label: 'Rename Database', value: DatabaseItemAction.Rename },
                { label: 'Delete Database', value: DatabaseItemAction.Delete },
                { label: '← Back', value: DatabaseItemAction.Back },
            ],
        })

        if (isCancel(action) || action === DatabaseItemAction.Back) return dbName

        const handler = actions[action as DatabaseItemAction]
        if (!handler) continue

        const outcome = await reportErrors(() => handler({ adapter, dbName }))
        if (outcome && outcome !== 'stay') return outcome.focus
    }
}

const actions: Partial<Record<DatabaseItemAction, ActionHandler>> = {
    [DatabaseItemAction.Clone]: cloneDatabase,
    [DatabaseItemAction.Rename]: renameDatabase,
    [DatabaseItemAction.Delete]: deleteDatabase,
}

async function cloneDatabase({ adapter, dbName }: ActionContext): Promise<ActionOutcome> {
    const value = await text({
        message: `Enter name for the clone of '${dbName}'`,
        initialValue: `${dbName}_copy`,
        validate: (value) => zodValidate(DbNameSchema, value),
    })

    if (isCancel(value)) return 'stay'

    await withSpinner(
        `Cloning '${dbName}' to '${value}'...`,
        () => adapter.cloneDatabase(dbName, value as string),
        `Database cloned successfully to '${value}'.`,
        'Clone failed.',
    )
    return { focus: value as string }
}

async function renameDatabase({ adapter, dbName }: ActionContext): Promise<ActionOutcome> {
    const value = await text({
        message: `Enter new name for '${dbName}'`,
        initialValue: dbName,
        validate: (value) =>
            value === dbName
                ? 'New name must be different from the current name.'
                : zodValidate(DbNameSchema, value),
    })

    if (isCancel(value)) return 'stay'

    await withSpinner(
        `Renaming '${dbName}' to '${value}'...`,
        () => adapter.renameDatabase(dbName, value as string),
        `Database renamed to '${value}'.`,
        'Rename failed.',
    )
    return { focus: value as string }
}

async function deleteDatabase({ adapter, dbName }: ActionContext): Promise<ActionOutcome> {
    const shouldDelete = await confirm({
        message: `Are you sure you want to PERMANENTLY DELETE database '${dbName}'?`,
        initialValue: false,
    })

    if (isCancel(shouldDelete) || !shouldDelete) return 'stay'

    await withSpinner(
        `Deleting database '${dbName}'...`,
        () => adapter.dropDatabase(dbName),
        `Database '${dbName}' deleted.`,
        'Delete failed.',
    )
    return { focus: dbName }
}
