import { note } from '@clack/prompts'
import { rm } from 'fs/promises'
import * as os from 'os'
import * as path from 'path'

import { AdapterError } from '@/errors'
import { isAuthenticationFailure, resolveMongoAuthSource } from '@/helpers/mongo-auth-source'
import { buildMongoHostUri, buildMongoUri } from '@/helpers/mongo-uri'
import {
    assertDifferentDbNames,
    assertValidDbName,
    logInfo,
    summarizeToolError,
} from '@/helpers/utils'
import type {
    AdapterHooks,
    DatabaseAdapter,
    DatabaseInfo,
    DbConfig,
    ImportOptions,
} from '@/interfaces'

const CONNECTION_TIMEOUT_MS = 10000
const PLACEHOLDER_COLLECTION = '_init'

export class MongoDbAdapter implements DatabaseAdapter {
    private static dependenciesChecked = false
    connectionError?: string
    private mongoshPath = 'mongosh'
    private mongodumpPath = 'mongodump'
    private mongorestorePath = 'mongorestore'
    private authRecoveryAttempted = false

    constructor(
        private config: DbConfig,
        private hooks?: AdapterHooks,
    ) {
        const mongosh = Bun.which('mongosh')
        const mongodump = Bun.which('mongodump')
        const mongorestore = Bun.which('mongorestore')

        if (mongosh) this.mongoshPath = mongosh
        if (mongodump) this.mongodumpPath = mongodump
        if (mongorestore) this.mongorestorePath = mongorestore
    }

    private getUri(dbName?: string): string {
        return buildMongoUri(this.config, dbName)
    }

    private getHostUri(): string {
        return buildMongoHostUri(this.config)
    }

    private verbose(message: string): void {
        if (this.config.verbose) {
            logInfo(`[MongoDB] ${message}`)
        }
    }

    private async runProcess(
        args: string[],
        captureStdout: boolean,
    ): Promise<{ exitCode: number; stdout: string; stderr: string }> {
        const proc = Bun.spawn(args, {
            stdout: captureStdout ? 'pipe' : this.config.verbose ? 'inherit' : 'ignore',
            stderr: 'pipe',
        })

        const [exitCode, stdout, stderr] = await Promise.all([
            proc.exited,
            captureStdout ? new Response(proc.stdout).text() : Promise.resolve(''),
            new Response(proc.stderr).text(),
        ])

        return { exitCode, stdout, stderr }
    }

    private async recoverAuthSource(): Promise<string | undefined> {
        if (this.authRecoveryAttempted) return undefined
        this.authRecoveryAttempted = true

        const authSource = await detectMongoAuthSource(this.config)
        if (!authSource) return undefined

        this.verbose(`Authentication failed, recovered using auth source '${authSource}'`)
        this.config = { ...this.config, authSource }
        await this.hooks?.onAuthSourceResolved?.(authSource)
        return authSource
    }

    private async run(
        buildArgs: () => string[],
        captureStdout = false,
    ): Promise<{ exitCode: number; stdout: string; stderr: string }> {
        const result = await this.runProcess(buildArgs(), captureStdout)
        if (result.exitCode === 0 || !isAuthenticationFailure(result.stderr)) return result

        if (!(await this.recoverAuthSource())) return result

        return this.runProcess(buildArgs(), captureStdout)
    }

    async testConnection(): Promise<boolean> {
        try {
            this.verbose(
                `Connecting to ${this.config.uri || `${this.config.host}:${this.config.port}`}...`,
            )

            const proc = Bun.spawn(
                [
                    this.mongoshPath,
                    this.getUri(),
                    '--quiet',
                    '--eval',
                    'db.runCommand({ ping: 1 })',
                ],
                {
                    stdout: 'ignore',
                    stderr: 'pipe',
                },
            )

            let timerId: Timer | undefined
            const timeout = new Promise<never>((_, reject) => {
                timerId = setTimeout(() => {
                    proc.kill()
                    reject(new Error('Connection timeout'))
                }, CONNECTION_TIMEOUT_MS)
            })

            const exitCode = await Promise.race([proc.exited, timeout])
            clearTimeout(timerId)

            if (exitCode === 0) {
                this.verbose('Connection successful')
                return true
            }
            this.connectionError = summarizeToolError(await new Response(proc.stderr).text())
            return false
        } catch (error) {
            this.connectionError = (error as Error).message
            if ((error as Error).message === 'Connection timeout') {
                this.verbose(`Connection timed out after ${CONNECTION_TIMEOUT_MS / 1000}s`)
            }
            return false
        }
    }

    async listDatabases(): Promise<DatabaseInfo[]> {
        this.verbose('Fetching database list...')

        const { exitCode, stdout: output } = await this.run(
            () => [
                this.mongoshPath,
                this.getUri('admin'),
                '--quiet',
                '--eval',
                'JSON.stringify(db.adminCommand({ listDatabases: 1 }).databases.map(d => ({ name: d.name, size: d.sizeOnDisk })))',
            ],
            true,
        )

        if (exitCode !== 0) {
            throw new AdapterError(`Failed to list databases (exit code ${exitCode})`)
        }

        const jsonLine = output
            .split('\n')
            .map((l) => l.trim())
            .find((l) => l.startsWith('['))

        if (!jsonLine) {
            return []
        }

        const parsed: Array<{ name: string; size: number }> = JSON.parse(jsonLine)

        const databases = parsed
            .filter((db) => !['admin', 'local', 'config'].includes(db.name))
            .map((db) => ({
                name: db.name,
                size: db.size > 0 ? formatBytes(db.size) : 'N/A',
            }))

        this.verbose(`Found ${databases.length} databases`)
        return databases
    }

    async getLocales(): Promise<{ locales: string[]; default: string }> {
        return { locales: [], default: '' }
    }

    async createDatabase(dbName: string): Promise<void> {
        assertValidDbName(dbName)
        this.verbose(`Creating database '${dbName}'...`)

        const { exitCode } = await this.run(() => [
            this.mongoshPath,
            this.getUri(dbName),
            '--quiet',
            '--eval',
            `db.createCollection("${PLACEHOLDER_COLLECTION}")`,
        ])

        if (exitCode !== 0) {
            throw new AdapterError(`Failed to create database '${dbName}' (exit code ${exitCode})`)
        }
        this.verbose(`Database '${dbName}' created`)
    }

    async dropDatabase(dbName: string): Promise<void> {
        assertValidDbName(dbName)
        this.verbose(`Dropping database '${dbName}'...`)

        const { exitCode } = await this.run(() => [
            this.mongoshPath,
            this.getUri(dbName),
            '--quiet',
            '--eval',
            'db.dropDatabase()',
        ])

        if (exitCode !== 0) {
            throw new AdapterError(`Failed to drop database '${dbName}' (exit code ${exitCode})`)
        }
        this.verbose(`Database '${dbName}' dropped`)
    }

    async renameDatabase(oldName: string, newName: string): Promise<void> {
        assertValidDbName(oldName)
        assertValidDbName(newName)
        assertDifferentDbNames(oldName, newName)
        this.verbose(`Renaming '${oldName}' to '${newName}' (dump → restore → drop)...`)

        await this.copyDatabase(oldName, newName)
        await this.dropDatabase(oldName)

        this.verbose(`Database renamed to '${newName}'`)
    }

    async cloneDatabase(sourceName: string, targetName: string): Promise<void> {
        assertValidDbName(sourceName)
        assertValidDbName(targetName)
        this.verbose(`Cloning '${sourceName}' to '${targetName}'...`)

        await this.copyDatabase(sourceName, targetName)

        this.verbose(`Database cloned to '${targetName}'`)
    }

    private async copyDatabase(sourceName: string, targetName: string): Promise<void> {
        const databases = await this.listDatabases()
        if (databases.some((db) => db.name === targetName)) {
            throw new AdapterError(`Database '${targetName}' already exists`)
        }

        const tmpFile = path.join(os.tmpdir(), `mongo_copy_${crypto.randomUUID()}.archive`)
        try {
            await this.dumpDatabase(sourceName, tmpFile)
            await this.restoreDatabase(tmpFile, sourceName, targetName)
        } finally {
            await rm(tmpFile, { force: true })
        }
    }

    async export(outputFile: string): Promise<void> {
        this.verbose(`Exporting '${this.config.database}' to '${outputFile}'...`)
        await this.dumpDatabase(this.config.database, outputFile)
        this.verbose(`Export completed: ${outputFile}`)
    }

    async import(inputFile: string, options?: ImportOptions): Promise<void> {
        const targetDb = this.config.database
        this.verbose(`Importing '${inputFile}' into '${targetDb}'...`)

        const sourceDbs = await this.readArchiveDatabases(inputFile)

        if (sourceDbs.length === 0) {
            throw new AdapterError(
                `Could not determine the source database of archive '${inputFile}'`,
            )
        }

        if (sourceDbs.length > 1 && !sourceDbs.includes(targetDb)) {
            throw new AdapterError(
                `Archive '${inputFile}' contains multiple databases (${sourceDbs.join(', ')}). Import it into one of these names instead of '${targetDb}'.`,
            )
        }

        const sourceDb = sourceDbs[0] as string
        const shouldRemap = sourceDbs.length === 1 && sourceDb !== targetDb
        const namespaceArgs = shouldRemap
            ? [`--nsFrom=${sourceDb}.*`, `--nsTo=${targetDb}.*`]
            : [`--nsInclude=${targetDb}.*`]

        if (shouldRemap) {
            this.verbose(`Remapping namespaces '${sourceDb}.*' to '${targetDb}.*'`)
        }
        if (options?.reset) {
            this.verbose('Drop mode enabled (--drop)')
        }

        const { exitCode, stderr: errorOutput } = await this.run(() => [
            this.mongorestorePath,
            `--uri=${this.getHostUri()}`,
            `--archive=${inputFile}`,
            ...namespaceArgs,
            ...(options?.reset ? ['--drop'] : []),
        ])

        if (exitCode !== 0) {
            throw new AdapterError(
                `mongorestore failed with exit code ${exitCode}${errorOutput ? `: ${errorOutput.trim()}` : ''}`,
            )
        }

        assertAllDocumentsRestored(errorOutput, targetDb)

        await this.dropPlaceholderCollection()
        this.verbose('Import completed successfully')
    }

    private async dropPlaceholderCollection(): Promise<void> {
        const script = [
            'const names = db.getCollectionNames()',
            `if (names.length > 1 && names.includes('${PLACEHOLDER_COLLECTION}') && db.getCollection('${PLACEHOLDER_COLLECTION}').countDocuments() === 0)`,
            `db.getCollection('${PLACEHOLDER_COLLECTION}').drop()`,
        ].join('\n')

        const proc = Bun.spawn(
            [this.mongoshPath, this.getUri(this.config.database), '--quiet', '--eval', script],
            {
                stdout: 'ignore',
                stderr: 'ignore',
            },
        )

        const exitCode = await proc.exited
        if (exitCode !== 0) {
            this.verbose(
                `Could not remove '${PLACEHOLDER_COLLECTION}' placeholder (exit code ${exitCode})`,
            )
            return
        }
        this.verbose(`Removed '${PLACEHOLDER_COLLECTION}' placeholder if it was left empty`)
    }

    private async readArchiveDatabases(archiveFile: string): Promise<string[]> {
        const { exitCode, stderr: output } = await this.run(() => [
            this.mongorestorePath,
            `--uri=${this.getHostUri()}`,
            `--archive=${archiveFile}`,
            '--dryRun',
            '--verbose',
        ])

        if (exitCode !== 0) {
            throw new AdapterError(
                `Failed to read archive '${archiveFile}'${output ? `: ${output.trim()}` : ''}`,
            )
        }

        const names = new Set<string>()
        for (const [, dbName] of output.matchAll(/archive prelude `([^`.]+)\./g)) {
            names.add(dbName as string)
        }
        for (const [, dbName] of output.matchAll(/found collection `([^`.]+)\./g)) {
            names.add(dbName as string)
        }

        return [...names]
    }

    private async dumpDatabase(dbName: string, archiveFile: string): Promise<void> {
        const { exitCode, stderr: errorOutput } = await this.run(() => [
            this.mongodumpPath,
            `--uri=${this.getHostUri()}`,
            `--db=${dbName}`,
            `--archive=${archiveFile}`,
        ])

        if (exitCode !== 0) {
            throw new AdapterError(
                `mongodump failed with exit code ${exitCode}${errorOutput ? `: ${errorOutput.trim()}` : ''}`,
            )
        }
    }

    private async restoreDatabase(
        archiveFile: string,
        fromDb: string,
        toDb: string,
    ): Promise<void> {
        const { exitCode, stderr: errorOutput } = await this.run(() => [
            this.mongorestorePath,
            `--uri=${this.getHostUri()}`,
            `--archive=${archiveFile}`,
            `--nsFrom=${fromDb}.*`,
            `--nsTo=${toDb}.*`,
        ])

        if (exitCode !== 0) {
            throw new AdapterError(
                `mongorestore failed with exit code ${exitCode}${errorOutput ? `: ${errorOutput.trim()}` : ''}`,
            )
        }

        assertAllDocumentsRestored(errorOutput, toDb)
    }

    checkDependencies(): void {
        if (MongoDbAdapter.dependenciesChecked) {
            return
        }

        const missing: string[] = []
        if (!Bun.which('mongosh')) missing.push('mongosh')
        if (!Bun.which('mongodump')) missing.push('mongodump')
        if (!Bun.which('mongorestore')) missing.push('mongorestore')

        if (missing.length > 0) {
            const missingList = missing.map((tool) => `  ✖ ${tool}`).join('\n')
            note(
                `${missingList}\n\nPlease install MongoDB Shell and MongoDB Database Tools to continue.`,
                '⚠️  Missing Required Tools',
            )

            throw new AdapterError(`Missing required tools: ${missing.join(', ')}`)
        }

        MongoDbAdapter.dependenciesChecked = true
    }
}

function assertAllDocumentsRestored(output: string, dbName: string): void {
    const failed = Number(output.match(/(\d+) document\(s\) failed to restore/)?.[1] ?? 0)
    if (failed > 0) {
        throw new AdapterError(
            `mongorestore could not restore ${failed} document(s) into '${dbName}': ${output.trim()}`,
        )
    }
}

export async function detectMongoAuthSource(config: DbConfig): Promise<string | undefined> {
    return resolveMongoAuthSource(config, (candidate) =>
        new MongoDbAdapter({ ...config, authSource: candidate }).testConnection(),
    )
}

function formatBytes(bytes: number): string {
    const units = ['B', 'KB', 'MB', 'GB']
    let i = 0
    let size = bytes
    while (size >= 1024 && i < units.length - 1) {
        size /= 1024
        i++
    }
    return `${size.toFixed(i === 0 ? 0 : 1)} ${units[i]}`
}
