import { z } from 'zod'

export enum DbType {
    Postgres = 'postgres',
    MongoDB = 'mongodb',
    MySQL = 'mysql',
    MariaDB = 'mariadb',
    MSSQL = 'mssql',
}

const DbTypeSchema = z.nativeEnum(DbType)

export const DbConfigSchema = z.object({
    id: z.string(),
    name: z.string(),
    type: DbTypeSchema,
    host: z.string(),
    port: z.number(),
    user: z.string(),
    password: z.string().default(''),
    database: z.string(),
    ssl: z.boolean().default(false),
    verbose: z.boolean().default(false),
    group: z.string().optional(),
    uri: z.string().optional(),
    authSource: z.string().optional(),
})

export type DbConfig = z.infer<typeof DbConfigSchema>

export const PreferencesSchema = z.object({
    lastDbDumpDir: z.string().optional(),
    lastConnectionConfigDir: z.string().optional(),
    fastImport: z.boolean().optional(),
    skipIndexes: z.boolean().optional(),
})

export type Preferences = z.infer<typeof PreferencesSchema>

export const ConfigFileSchema = z.object({
    connections: z.array(DbConfigSchema),
    preferences: PreferencesSchema.default({}),
})

export interface AdapterHooks {
    onAuthSourceResolved?: (authSource: string) => void | Promise<void>
}

export interface ImportOptions {
    reset?: boolean
}

export interface DatabaseInfo {
    name: string
    size: string
}

export interface DatabaseAdapter {
    readonly connectionError?: string
    testConnection(): Promise<boolean>
    listDatabases(): Promise<DatabaseInfo[]>
    getLocales(): Promise<{ locales: string[]; default: string }>
    createDatabase(dbName: string, options?: { locale?: string }): Promise<void>
    dropDatabase(dbName: string): Promise<void>
    renameDatabase(oldName: string, newName: string): Promise<void>
    cloneDatabase(sourceName: string, targetName: string): Promise<void>
    export(outputFile: string): Promise<void>
    import(inputFile: string, options?: ImportOptions): Promise<void>
    checkDependencies(): void
}
