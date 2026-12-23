import { DbCliError } from '@/errors'
import { logError, logWarn } from '@/helpers/utils'

export async function reportErrors<T>(action: () => Promise<T>): Promise<T | undefined> {
    try {
        return await action()
    } catch (error: unknown) {
        if (error instanceof DbCliError) {
            logWarn(error.message)
        } else {
            logError(`Error: ${(error as Error).message}`)
        }
        return undefined
    }
}
