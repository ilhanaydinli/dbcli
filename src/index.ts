#!/usr/bin/env bun
import { note, outro } from '@clack/prompts'

import { App } from '@/cli/app'
import { onKey } from '@/helpers/keyboard'
import { checkForUpdate, readPendingUpdate } from '@/helpers/update-checker'
import { logError, logInfo } from '@/helpers/utils'

import pkg from '../package.json'

const cachedPending = readPendingUpdate(pkg.version)
const updateAbort = new AbortController()

let liveUpdate: string | null = null
void checkForUpdate(pkg.version, undefined, updateAbort.signal).then((version) => {
    liveUpdate = version
})

function setupGracefulShutdown(): void {
    const shutdown = (signal: string) => {
        logInfo(`${signal} received. Shutting down gracefully...`)
        process.exit(0)
    }

    process.on('SIGINT', () => shutdown('SIGINT'))
    process.on('SIGTERM', () => shutdown('SIGTERM'))

    // Raw mode turns Ctrl+C into a key press, so child processes never receive a SIGINT.
    onKey(
        (key) => key.ctrl === true && key.name === 'c',
        () => {
            process.stdout.write('\x1b[?25h\n')
            if (Bun.which('pkill')) Bun.spawnSync(['pkill', '-P', String(process.pid)])
            process.exit(130)
        },
    )
}

setupGracefulShutdown()

function showUpdateNote(latestVersion: string): void {
    note(
        `${pkg.version}  →  ${latestVersion}\n\nbun install -g @ilhanaydinli/dbcli`,
        '✨ Update available',
    )
}

async function main(): Promise<void> {
    const app = new App()
    await app.run(cachedPending ? () => showUpdateNote(cachedPending) : undefined)
}

main()
    .then(() => {
        updateAbort.abort()
        if (liveUpdate && liveUpdate !== cachedPending) {
            showUpdateNote(liveUpdate)
        }
        outro('Goodbye!')
    })
    .catch((error) => {
        logError(`Fatal error: ${(error as Error).message}`)
        process.exit(1)
    })
