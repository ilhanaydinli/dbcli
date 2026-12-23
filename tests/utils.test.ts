import { describe, expect, it } from 'bun:test'

import {
    formatConnectionLabel,
    formatElapsed,
    localDateStamp,
    parseConnectionUrl,
    parseMongoUrl,
    summarizeToolError,
} from '@/helpers/utils'
import { DbType } from '@/interfaces'
import {
    DbNameSchema,
    FilenameSchema,
    MongoUriSchema,
    PortSchema,
    zodValidate,
} from '@/validations'

describe('DbNameSchema', () => {
    it('should accept valid alphanumeric names', () => {
        expect(zodValidate(DbNameSchema, 'mydb')).toBeUndefined()
        expect(zodValidate(DbNameSchema, 'my_db')).toBeUndefined()
        expect(zodValidate(DbNameSchema, 'MyDatabase123')).toBeUndefined()
        expect(zodValidate(DbNameSchema, 'DB_NAME_2024')).toBeUndefined()
    })

    it('should accept single characters and hyphens', () => {
        expect(zodValidate(DbNameSchema, 'a')).toBeUndefined()
        expect(zodValidate(DbNameSchema, 'Z')).toBeUndefined()
        expect(zodValidate(DbNameSchema, '1')).toBeUndefined()
        expect(zodValidate(DbNameSchema, '_')).toBeUndefined()
        expect(zodValidate(DbNameSchema, 'my-db')).toBeUndefined()
    })

    it('should reject names with special characters', () => {
        const errorMsg =
            'Invalid name. Only alphanumeric characters, underscores, and hyphens allowed.'
        expect(zodValidate(DbNameSchema, 'my.db')).toBe(errorMsg)
        expect(zodValidate(DbNameSchema, 'my db')).toBe(errorMsg)
        expect(zodValidate(DbNameSchema, 'db@name')).toBe(errorMsg)
        expect(zodValidate(DbNameSchema, 'db!name')).toBe(errorMsg)
    })

    it('should reject empty string', () => {
        expect(zodValidate(DbNameSchema, '')).toBe('Name is required')
    })
})

describe('FilenameSchema', () => {
    it('should accept valid filenames', () => {
        expect(zodValidate(FilenameSchema, 'file.sql')).toBeUndefined()
        expect(zodValidate(FilenameSchema, 'backup_2024.sql')).toBeUndefined()
        expect(zodValidate(FilenameSchema, 'my-file.json')).toBeUndefined()
    })

    it('should reject empty filename', () => {
        expect(zodValidate(FilenameSchema, '')).toBe('Filename is required')
    })

    it('should reject undefined filename', () => {
        expect(zodValidate(FilenameSchema, undefined)).toBeDefined()
    })

    it('should reject path separators', () => {
        expect(zodValidate(FilenameSchema, 'path/file.sql')).toContain('path separators')
        expect(zodValidate(FilenameSchema, 'path\\file.sql')).toContain('path separators')
    })

    it('should reject invalid characters', () => {
        expect(zodValidate(FilenameSchema, 'file<name>.sql')).toContain('invalid characters')
        expect(zodValidate(FilenameSchema, 'file:name.sql')).toContain('invalid characters')
    })
})

describe('parseConnectionUrl', () => {
    it('should parse a full PostgreSQL URL', () => {
        const result = parseConnectionUrl('postgresql://admin:secret@db.example.com:5433/mydb')
        expect(result).toEqual({
            host: 'db.example.com',
            port: 5433,
            user: 'admin',
            password: 'secret',
            database: 'mydb',
            ssl: false,
        })
    })

    it('should parse URL with sslmode=require', () => {
        const result = parseConnectionUrl('postgresql://user:pass@host:5432/db?sslmode=require')
        expect(result).not.toBeNull()
        expect(result!.ssl).toBe(true)
    })

    it('should handle postgres:// protocol', () => {
        const result = parseConnectionUrl('postgres://user:pass@localhost/mydb')
        expect(result).not.toBeNull()
        expect(result!.host).toBe('localhost')
        expect(result!.database).toBe('mydb')
    })

    it('should use defaults for missing parts', () => {
        const result = parseConnectionUrl('postgresql://@localhost')
        expect(result).not.toBeNull()
        expect(result!.port).toBe(5432)
        expect(result!.database).toBe('postgres')
        expect(result!.user).toBe('postgres')
    })

    it('should decode URL-encoded password', () => {
        const result = parseConnectionUrl('postgresql://user:p%40ss%23word@host/db')
        expect(result).not.toBeNull()
        expect(result!.password).toBe('p@ss#word')
    })

    it('should return null for invalid URL', () => {
        expect(parseConnectionUrl('not-a-url')).toBeNull()
        expect(parseConnectionUrl('mysql://user:pass@host/db')).toBeNull()
        expect(parseConnectionUrl('')).toBeNull()
    })
})

describe('parseMongoUrl', () => {
    it('should parse a full mongodb:// URL', () => {
        const result = parseMongoUrl('mongodb://admin:secret@db.example.com:27017/mydb')
        expect(result).toEqual({
            host: 'db.example.com',
            port: 27017,
            user: 'admin',
            password: 'secret',
            database: 'mydb',
            ssl: false,
        })
    })

    it('should parse mongodb+srv:// URL', () => {
        const result = parseMongoUrl('mongodb+srv://user:pass@cluster.mongodb.net/mydb')
        expect(result).not.toBeNull()
        expect(result!.host).toBe('cluster.mongodb.net')
        expect(result!.database).toBe('mydb')
        expect(result!.port).toBe(27017)
    })

    it('should detect tls=true', () => {
        const result = parseMongoUrl('mongodb://user:pass@host:27017/db?tls=true')
        expect(result).not.toBeNull()
        expect(result!.ssl).toBe(true)
    })

    it('should detect ssl=true', () => {
        const result = parseMongoUrl('mongodb://user:pass@host:27017/db?ssl=true')
        expect(result).not.toBeNull()
        expect(result!.ssl).toBe(true)
    })

    it('should default to port 27017 when not specified', () => {
        const result = parseMongoUrl('mongodb://localhost/mydb')
        expect(result).not.toBeNull()
        expect(result!.port).toBe(27017)
    })

    it('should default database to admin when not specified', () => {
        const result = parseMongoUrl('mongodb://localhost/')
        expect(result).not.toBeNull()
        expect(result!.database).toBe('admin')
    })

    it('should decode URL-encoded credentials', () => {
        const result = parseMongoUrl('mongodb://user:p%40ss%23word@host:27017/db')
        expect(result).not.toBeNull()
        expect(result!.password).toBe('p@ss#word')
    })

    it('should return null for non-mongo URLs', () => {
        expect(parseMongoUrl('postgresql://user:pass@host/db')).toBeNull()
        expect(parseMongoUrl('https://example.com')).toBeNull()
        expect(parseMongoUrl('not-a-url')).toBeNull()
        expect(parseMongoUrl('')).toBeNull()
    })
})

describe('MongoUriSchema', () => {
    it('should accept valid mongodb:// URIs', () => {
        expect(zodValidate(MongoUriSchema, 'mongodb://localhost:27017/mydb')).toBeUndefined()
        expect(zodValidate(MongoUriSchema, 'mongodb://user:pass@host:27017/db')).toBeUndefined()
    })

    it('should accept valid mongodb+srv:// URIs', () => {
        expect(
            zodValidate(MongoUriSchema, 'mongodb+srv://user:pass@cluster.mongodb.net/mydb'),
        ).toBeUndefined()
    })

    it('should reject non-mongo URIs', () => {
        expect(zodValidate(MongoUriSchema, 'postgresql://user:pass@host/db')).toBeDefined()
        expect(zodValidate(MongoUriSchema, 'https://example.com')).toBeDefined()
        expect(zodValidate(MongoUriSchema, 'just-a-string')).toBeDefined()
    })

    it('should reject empty string', () => {
        expect(zodValidate(MongoUriSchema, '')).toBe('MongoDB URI is required')
    })
})

describe('PortSchema', () => {
    it('should validate correct ports', () => {
        expect(zodValidate(PortSchema, '5432')).toBeUndefined()
        expect(zodValidate(PortSchema, 5432)).toBeUndefined()
        expect(zodValidate(PortSchema, '1')).toBeUndefined()
        expect(zodValidate(PortSchema, '65535')).toBeUndefined()
    })

    it('should reject invalid ports', () => {
        expect(zodValidate(PortSchema, '0')).toBe('Port must be valid')
        expect(zodValidate(PortSchema, '-1')).toBe('Port must be valid')
        expect(zodValidate(PortSchema, '65536')).toBe('Port must be valid')
        expect(zodValidate(PortSchema, 'abc')).toBeDefined()
    })
})

describe('formatElapsed', () => {
    it('uses ms under one second', () => {
        expect(formatElapsed(0)).toBe('0ms')
        expect(formatElapsed(500)).toBe('500ms')
        expect(formatElapsed(999)).toBe('999ms')
    })

    it('uses seconds under one minute', () => {
        expect(formatElapsed(1000)).toBe('1s')
        expect(formatElapsed(45_000)).toBe('45s')
        expect(formatElapsed(59_999)).toBe('59s')
    })

    it('uses minutes (with optional seconds) under one hour', () => {
        expect(formatElapsed(60_000)).toBe('1m')
        expect(formatElapsed(65_000)).toBe('1m 5s')
        expect(formatElapsed(3_599_000)).toBe('59m 59s')
    })

    it('uses hours and minutes for long durations', () => {
        expect(formatElapsed(3_600_000)).toBe('1h')
        expect(formatElapsed(3_660_000)).toBe('1h 1m')
        expect(formatElapsed(7_500_000)).toBe('2h 5m')
    })
})

describe('replica set uris', () => {
    const uri = 'mongodb://user:pass@a.example.com:27018,b.example.com:27019/shopdb'

    it('should parse using the first host', () => {
        const result = parseMongoUrl(uri)
        expect(result?.host).toBe('a.example.com')
        expect(result?.port).toBe(27018)
        expect(result?.database).toBe('shopdb')
    })

    it('should not break the connection label', () => {
        const label = formatConnectionLabel({
            id: 'x',
            name: 'Cluster',
            type: DbType.MongoDB,
            host: 'localhost',
            port: 27017,
            user: '',
            password: '',
            database: 'shopdb',
            ssl: false,
            verbose: false,
            uri,
        })
        expect(label).toContain('a.example.com:shopdb')
    })
})

describe('summarizeToolError', () => {
    it('should return the first meaningful line', () => {
        const output = '\nmysql: [Warning] Using a password\nERROR 1045: Access denied\nmore'
        expect(summarizeToolError(output)).toBe('ERROR 1045: Access denied')
    })

    it('should return undefined when there is no output', () => {
        expect(summarizeToolError('\n')).toBeUndefined()
    })
})

describe('localDateStamp', () => {
    it('should use the local calendar day', () => {
        expect(localDateStamp(new Date(2026, 0, 5, 0, 30))).toBe('2026-01-05')
    })
})
