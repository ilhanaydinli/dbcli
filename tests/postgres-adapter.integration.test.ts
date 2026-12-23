import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { existsSync, unlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { PostgresAdapter } from '@/adapters/postgres-adapter'
import { AdapterError } from '@/errors'
import type { DbConfig } from '@/interfaces'
import { DbType } from '@/interfaces'

const TEST_DB_PREFIX = 'db_cli_test_'
const testDbName = `${TEST_DB_PREFIX}${Date.now()}`
const cloneDbName = `${testDbName}_clone`
const renameDbName = `${testDbName}_renamed`
const importDbName = `${testDbName}_import`
const schemaSourceDbName = `${testDbName}_schema_src`
const schemaTargetDbName = `${testDbName}_schema_dst`

async function runSql(dbName: string, sql: string): Promise<string> {
    const proc = Bun.spawn(
        [
            'psql',
            '-h',
            process.env.POSTGRES_HOST!,
            '-p',
            process.env.POSTGRES_PORT!,
            '-U',
            process.env.POSTGRES_USER!,
            '-d',
            dbName,
            '-qtA',
            '-c',
            sql,
        ],
        {
            env: { ...process.env, PGPASSWORD: process.env.POSTGRES_PASSWORD! },
            stdout: 'pipe',
            stderr: 'ignore',
        },
    )
    const output = await new Response(proc.stdout).text()
    await proc.exited
    return output.trim()
}

async function listSchemas(dbName: string): Promise<string[]> {
    const output = await runSql(
        dbName,
        "select nspname from pg_namespace where nspname not like 'pg\\_%' and nspname <> 'information_schema' order by 1",
    )
    return output ? output.split('\n') : []
}

const testConfig: DbConfig = {
    id: 'test-connection',
    name: 'Test PostgreSQL',
    type: DbType.Postgres,
    host: process.env.POSTGRES_HOST!,
    port: parseInt(process.env.POSTGRES_PORT!),
    user: process.env.POSTGRES_USER!,
    password: process.env.POSTGRES_PASSWORD!,
    database: process.env.POSTGRES_DB!,
    ssl: false,
    verbose: false,
}

describe('PostgresAdapter Integration Tests', () => {
    let adapter: PostgresAdapter
    const createdDatabases: string[] = []

    beforeAll(() => {
        adapter = new PostgresAdapter(testConfig)
    })

    afterAll(async () => {
        for (const db of createdDatabases) {
            try {
                const cleanupAdapter = new PostgresAdapter({ ...testConfig, database: 'postgres' })
                await cleanupAdapter.dropDatabase(db)
            } catch {
                // Ignore cleanup errors
            }
        }
    })

    describe('checkDependencies', () => {
        it('should not throw when psql and pg_dump are installed', () => {
            expect(() => adapter.checkDependencies()).not.toThrow()
        })
    })

    describe('testConnection', () => {
        it('should return true for valid connection', async () => {
            const result = await adapter.testConnection()
            expect(result).toBe(true)
        })

        it('should return false for invalid connection', async () => {
            const badAdapter = new PostgresAdapter({
                ...testConfig,
                host: 'invalid-host-that-does-not-exist',
            })
            const result = await badAdapter.testConnection()
            expect(result).toBe(false)
            expect(badAdapter.connectionError).toContain('could not translate host name')
        }, 15000)
    })

    describe('listDatabases', () => {
        it('should return an array of database info with names and sizes', async () => {
            const databases = await adapter.listDatabases()
            expect(Array.isArray(databases)).toBe(true)
            expect(databases.length).toBeGreaterThan(0)
            expect(databases.some((db) => db.name === 'postgres')).toBe(true)
            expect(databases[0]).toHaveProperty('name')
            expect(databases[0]).toHaveProperty('size')
        })
    })

    describe('createDatabase', () => {
        it('should create a new database', async () => {
            await adapter.createDatabase(testDbName)
            createdDatabases.push(testDbName)

            const databases = await adapter.listDatabases()
            expect(databases.some((db) => db.name === testDbName)).toBe(true)
        })

        it('should throw AdapterError for invalid database name', async () => {
            await expect(adapter.createDatabase('invalid-name!')).rejects.toThrow()
        })

        it('should throw when creating duplicate database', async () => {
            await expect(adapter.createDatabase(testDbName)).rejects.toThrow(AdapterError)
        })
    })

    describe('cloneDatabase', () => {
        it('should clone an existing database', async () => {
            await adapter.cloneDatabase(testDbName, cloneDbName)
            createdDatabases.push(cloneDbName)

            const databases = await adapter.listDatabases()
            expect(databases.some((db) => db.name === cloneDbName)).toBe(true)
        })
    })

    describe('renameDatabase', () => {
        it('should rename a database', async () => {
            await adapter.renameDatabase(cloneDbName, renameDbName)

            const idx = createdDatabases.indexOf(cloneDbName)
            if (idx !== -1) createdDatabases[idx] = renameDbName

            const databases = await adapter.listDatabases()
            expect(databases.some((db) => db.name === cloneDbName)).toBe(false)
            expect(databases.some((db) => db.name === renameDbName)).toBe(true)
        })
    })

    describe('databases with active sessions', () => {
        const busyDbName = `${testDbName}_busy`
        const busyRenamedDbName = `${testDbName}_busy_renamed`

        async function holdSession(dbName: string): Promise<void> {
            void runSql(dbName, 'select pg_sleep(30)')
            const countSql = `select count(*) from pg_stat_activity where datname = '${dbName}'`
            while ((await runSql('postgres', countSql)) === '0') await Bun.sleep(50)
        }

        it('should include the server error when an operation fails', async () => {
            await adapter.createDatabase(busyDbName)
            createdDatabases.push(busyDbName)

            await expect(adapter.renameDatabase(busyDbName, testDbName)).rejects.toThrow(
                /already exists/,
            )
        })

        it('should rename a database that has an open session', async () => {
            await holdSession(busyDbName)
            await adapter.renameDatabase(busyDbName, busyRenamedDbName)
            createdDatabases.push(busyRenamedDbName)

            const names = (await adapter.listDatabases()).map((db) => db.name)
            expect(names).toContain(busyRenamedDbName)
            expect(names).not.toContain(busyDbName)
        })

        it('should drop a database that has an open session', async () => {
            await holdSession(busyRenamedDbName)
            await adapter.dropDatabase(busyRenamedDbName)

            const names = (await adapter.listDatabases()).map((db) => db.name)
            expect(names).not.toContain(busyRenamedDbName)
        })
    })

    describe('listDatabases with limited privileges', () => {
        const role = `${testDbName}_limited`

        afterAll(async () => {
            await runSql('postgres', `DROP ROLE IF EXISTS "${role}"`)
        })

        it('should list databases the user cannot connect to', async () => {
            await runSql('postgres', `CREATE ROLE "${role}" LOGIN PASSWORD 'limited'`)
            await runSql('postgres', `REVOKE CONNECT ON DATABASE "${testDbName}" FROM PUBLIC`)

            const limited = new PostgresAdapter({
                ...testConfig,
                user: role,
                password: 'limited',
                database: 'postgres',
            })
            const databases = await limited.listDatabases()
            expect(databases.find((db) => db.name === testDbName)?.size).toBe('N/A')
        })
    })

    describe('export and import', () => {
        const exportFile = join(tmpdir(), `db_cli_test_export_${Date.now()}.sql`)

        afterAll(() => {
            if (existsSync(exportFile)) unlinkSync(exportFile)
        })

        it('should export database to file', async () => {
            const exportAdapter = new PostgresAdapter({ ...testConfig, database: testDbName })
            await exportAdapter.export(exportFile)

            expect(existsSync(exportFile)).toBe(true)
        })

        it('should import SQL file into database', async () => {
            await adapter.createDatabase(importDbName)
            createdDatabases.push(importDbName)

            const importAdapter = new PostgresAdapter({ ...testConfig, database: importDbName })
            await importAdapter.import(exportFile)
        })

        it('should import with reset option', async () => {
            const importAdapter = new PostgresAdapter({ ...testConfig, database: importDbName })
            await importAdapter.import(exportFile, { reset: true })
        })
    })

    describe('import into a database holding non-public schemas', () => {
        const schemaExportFile = join(tmpdir(), `db_cli_schema_export_${Date.now()}.sql`)

        beforeAll(async () => {
            await adapter.createDatabase(schemaSourceDbName)
            createdDatabases.push(schemaSourceDbName)
            await runSql(
                schemaSourceDbName,
                "CREATE SCHEMA drizzle; CREATE TABLE drizzle.migrations(hash text); INSERT INTO drizzle.migrations VALUES ('from-dump'); CREATE TABLE public.users(name text); INSERT INTO public.users VALUES ('ali')",
            )

            const exportAdapter = new PostgresAdapter({
                ...testConfig,
                database: schemaSourceDbName,
            })
            await exportAdapter.export(schemaExportFile)

            await adapter.createDatabase(schemaTargetDbName)
            createdDatabases.push(schemaTargetDbName)
            await runSql(
                schemaTargetDbName,
                "CREATE SCHEMA drizzle; CREATE TABLE drizzle.migrations(hash text); INSERT INTO drizzle.migrations VALUES ('stale')",
            )
        })

        afterAll(() => {
            if (existsSync(schemaExportFile)) unlinkSync(schemaExportFile)
        })

        it('should drop non-public schemas when resetting', async () => {
            expect(await listSchemas(schemaTargetDbName)).toContain('drizzle')

            const importAdapter = new PostgresAdapter({
                ...testConfig,
                database: schemaTargetDbName,
            })
            await importAdapter.import(schemaExportFile, { reset: true })

            expect(await listSchemas(schemaTargetDbName)).toEqual(['drizzle', 'public'])
            expect(await runSql(schemaTargetDbName, 'select hash from drizzle.migrations')).toBe(
                'from-dump',
            )
            expect(await runSql(schemaTargetDbName, 'select name from public.users')).toBe('ali')
        })

        it('should point at the reset option when importing without it fails', async () => {
            const importAdapter = new PostgresAdapter({
                ...testConfig,
                database: schemaTargetDbName,
            })

            await expect(importAdapter.import(schemaExportFile)).rejects.toThrow(/reset/i)
        })
    })

    describe('dropDatabase', () => {
        it('should drop an existing database', async () => {
            await adapter.dropDatabase(renameDbName)
            const idx = createdDatabases.indexOf(renameDbName)
            if (idx !== -1) createdDatabases.splice(idx, 1)

            const databases = await adapter.listDatabases()
            expect(databases.some((db) => db.name === renameDbName)).toBe(false)
        })

        it('should drop the test database', async () => {
            await adapter.dropDatabase(testDbName)
            const idx = createdDatabases.indexOf(testDbName)
            if (idx !== -1) createdDatabases.splice(idx, 1)

            const databases = await adapter.listDatabases()
            expect(databases.some((db) => db.name === testDbName)).toBe(false)
        })
    })
})
