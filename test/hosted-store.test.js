import { existsSync, readFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { tempDir } from '@nera-static/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decrypt, encrypt, hashToken, parseKey, randomToken } from '../src/hosted/crypto.js'
import { backupDatabase, createStore, PURGE_INTERVAL_MS, schedulePurge, TTL } from '../src/hosted/store.js'

const KEY = Buffer.alloc(32, 7).toString('base64')
const OTHER_KEY = Buffer.alloc(32, 9).toString('hex')

const PARAMS = { codeChallenge: 'challenge', redirectUri: 'https://claude.ai/api/mcp/auth_callback', state: 'client-state', scopes: ['mcp'], resource: 'https://mcp.example/mcp' }
const GITHUB_USER = {
    id: 4242,
    login: 'octo',
    accessToken: 'ghu_plaintextAccessToken0001',
    accessTokenExpiresAt: 2_000_000_000,
    refreshToken: 'ghr_plaintextRefreshToken0001',
    refreshTokenExpiresAt: 2_100_000_000,
}

let tmp
let file
let clock
let store

const now = () => clock

beforeEach(async () => {
    tmp = tempDir('nera-mcp-store-')
    file = path.join(tmp, 'auth.sqlite')
    clock = 1_800_000_000_000
    store = createStore({ file, key: KEY, now })
})

afterEach(async () => {
    try {
        store.close()
    } catch {
        // already closed by the test
    }
})

/** Everything SQLite wrote, main file and write-ahead log, as one string. */
function databaseBytes() {
    return [file, `${file}-wal`].filter((part) => existsSync(part)).map((part) => readFileSync(part).toString('latin1')).join('')
}

/** Counts a table's rows straight from the file, past the store. */
function countRows(table) {
    const db = new DatabaseSync(file)
    try {
        return db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n
    } finally {
        db.close()
    }
}

describe('crypto', () => {
    it('accepts a 32-byte key as base64 or hex and refuses anything else', () => {
        expect(parseKey(KEY)).toHaveLength(32)
        expect(parseKey(OTHER_KEY)).toHaveLength(32)
        expect(() => parseKey('too-short')).toThrow(/32 bytes/)
        expect(() => parseKey(Buffer.alloc(16).toString('base64'))).toThrow(/32 bytes/)
        expect(() => parseKey(undefined)).toThrow(/openssl rand -base64 32/)
    })

    it('round-trips, with a fresh IV per encryption', () => {
        const key = parseKey(KEY)
        const first = encrypt(key, 'secret')
        const second = encrypt(key, 'secret')
        expect(first).not.toBe(second)
        expect(first.split('.')[1]).not.toBe(second.split('.')[1])
        expect(decrypt(key, first)).toBe('secret')
        expect(decrypt(key, second)).toBe('secret')
    })

    it('refuses a wrong key and an altered value instead of returning garbage', () => {
        const blob = encrypt(parseKey(KEY), 'secret')
        expect(() => decrypt(parseKey(OTHER_KEY), blob)).toThrow(/token key differs/)
        const [version, iv, tag, ciphertext] = blob.split('.')
        const flipped = Buffer.from(ciphertext, 'base64url')
        flipped[0] ^= 1
        expect(() => decrypt(parseKey(KEY), [version, iv, tag, flipped.toString('base64url')].join('.'))).toThrow(/altered/)
        expect(() => decrypt(parseKey(KEY), [version, iv, Buffer.alloc(16).toString('base64url'), ciphertext].join('.'))).toThrow(/altered/)
        expect(() => decrypt(parseKey(KEY), 'plain')).toThrow(/known format/)
    })

    it('hashes with SHA-256 and makes 256-bit URL-safe tokens', () => {
        expect(hashToken('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
        expect(randomToken()).toMatch(/^[A-Za-z0-9_-]{43}$/)
        expect(randomToken()).not.toBe(randomToken())
    })
})

describe('createStore', () => {
    it('refuses to open without a valid key', () => {
        expect(() => createStore({ file: ':memory:', key: 'nope' })).toThrow(/32 bytes/)
    })

    it('persists a registered client, its secret encrypted, across a reopen', () => {
        const client = { client_id: 'client-1', client_id_issued_at: 1, client_secret: 'client-secret-plaintext', redirect_uris: [PARAMS.redirectUri] }
        store.saveClient(client)
        store.close()
        expect(databaseBytes()).not.toContain('client-secret-plaintext')
        store = createStore({ file, key: KEY, now })
        expect(store.getClient('client-1')).toEqual(client)
        expect(store.getClient('unknown')).toBeUndefined()
    })

    it('stores a public client without a secret', () => {
        store.saveClient({ client_id: 'public', redirect_uris: [PARAMS.redirectUri], token_endpoint_auth_method: 'none' })
        expect(store.getClient('public')).not.toHaveProperty('client_secret')
    })

    it('hands a pending authorization back once, by its state and to its own browser', () => {
        const { state, browserToken } = store.savePending({ clientId: 'client-1', params: PARAMS })
        expect(browserToken).not.toBe(state)
        expect(store.takePending('forged', browserToken)).toBeNull()
        expect(store.takePending(state, browserToken)).toEqual({ clientId: 'client-1', params: PARAMS, approved: false })
        expect(store.takePending(state, browserToken)).toBeNull()
    })

    it('records Approve once, for the browser the pending authorization was issued to', () => {
        const { state, browserToken } = store.savePending({ clientId: 'client-1', params: PARAMS })
        expect(store.approvePending(state, 'another-browser')).toBe(false)
        expect(store.approvePending(state, undefined)).toBe(false)
        expect(store.getPending(state, browserToken)).toMatchObject({ approved: false })
        expect(store.approvePending(state, browserToken)).toBe(true)
        expect(store.approvePending(state, browserToken)).toBe(false)
        expect(store.getPending(state, 'another-browser')).toBeNull()
        expect(store.getPending(state, browserToken)).toEqual({ clientId: 'client-1', params: PARAMS, approved: true })
        expect(store.takePending(state, browserToken)).toMatchObject({ approved: true })
    })

    it('uses a pending authorization up even when another browser takes it', () => {
        const { state, browserToken } = store.savePending({ clientId: 'client-1', params: PARAMS })
        store.approvePending(state, browserToken)
        expect(store.takePending(state, 'another-browser')).toBeNull()
        expect(store.takePending(state, browserToken)).toBeNull()
    })

    it('lets a pending authorization expire', () => {
        const { state, browserToken } = store.savePending({ clientId: 'client-1', params: PARAMS })
        clock += TTL.pending * 1000
        expect(store.approvePending(state, browserToken)).toBe(false)
        expect(store.getPending(state, browserToken)).toBeNull()
        expect(store.takePending(state, browserToken)).toBeNull()
    })

    it('reads a code without using it up, then uses it up once', () => {
        const code = store.saveCode({ clientId: 'client-1', userId: 4242, params: PARAMS })
        expect(store.getCode(code)).toMatchObject({ clientId: 'client-1', userId: '4242', codeChallenge: 'challenge' })
        expect(store.getCode(code)).not.toBeNull()
        expect(store.takeCode(code)).toMatchObject({ clientId: 'client-1', redirectUri: PARAMS.redirectUri })
        expect(store.takeCode(code)).toBeNull()
        expect(store.getCode(code)).toBeNull()
    })

    it('refuses a code after ten minutes', () => {
        const code = store.saveCode({ clientId: 'client-1', userId: 1, params: PARAMS })
        clock += TTL.code * 1000
        expect(store.getCode(code)).toBeNull()
        expect(store.takeCode(code)).toBeNull()
    })

    it('issues access tokens that verify until they expire', () => {
        const tokens = store.issueTokens({ clientId: 'client-1', userId: 4242, scopes: ['mcp'], resource: PARAMS.resource })
        expect(tokens.expiresIn).toBe(3600)
        expect(store.getAccessToken(tokens.accessToken)).toEqual({
            kind: 'access',
            clientId: 'client-1',
            userId: '4242',
            scopes: ['mcp'],
            resource: PARAMS.resource,
            expiresAt: tokens.accessExpiresAt,
        })
        expect(store.getAccessToken(tokens.refreshToken)).toBeNull()
        expect(store.getAccessToken('unknown')).toBeNull()
        clock += TTL.access * 1000
        expect(store.getAccessToken(tokens.accessToken)).toBeNull()
    })

    it('rotates a refresh token and refuses the old one afterwards', () => {
        const first = store.issueTokens({ clientId: 'client-1', userId: 4242, scopes: ['mcp', 'read'] })
        const second = store.rotateRefreshToken(first.refreshToken, { clientId: 'client-1' })
        expect(second.refreshToken).not.toBe(first.refreshToken)
        expect(second.scopes).toEqual(['mcp', 'read'])
        expect(store.getAccessToken(second.accessToken)).toMatchObject({ userId: '4242' })
        expect(store.rotateRefreshToken(second.refreshToken, { clientId: 'client-1', scopes: ['mcp'] }).scopes).toEqual(['mcp'])
        expect(store.rotateRefreshToken(first.refreshToken, { clientId: 'client-1' })).toBeNull()
    })

    it('refuses a refresh by another client, a widened scope, an access token or an expired token', () => {
        const tokens = store.issueTokens({ clientId: 'client-1', userId: 1, scopes: ['mcp'] })
        expect(store.rotateRefreshToken(tokens.refreshToken, { clientId: 'client-2' })).toBeNull()
        expect(store.rotateRefreshToken(tokens.refreshToken, { clientId: 'client-1', scopes: ['admin'] })).toBeNull()
        expect(store.rotateRefreshToken(tokens.accessToken, { clientId: 'client-1' })).toBeNull()
        clock += TTL.refresh * 1000
        expect(store.rotateRefreshToken(tokens.refreshToken, { clientId: 'client-1' })).toBeNull()
    })

    it('revokes the tokens of a code\'s first use when the code comes again, also through the read-only lookup', () => {
        for (const replay of ['takeCode', 'getCode']) {
            const code = store.saveCode({ clientId: 'client-1', userId: 4242, params: PARAMS })
            const { grantId } = store.takeCode(code)
            const tokens = store.issueTokens({ clientId: 'client-1', userId: 4242, grantId })
            const rotated = store.rotateRefreshToken(tokens.refreshToken, { clientId: 'client-1' })
            const bystander = store.issueTokens({ clientId: 'client-1', userId: 4242 })

            expect(store[replay](code)).toBeNull()
            expect(store.getAccessToken(tokens.accessToken)).toBeNull()
            expect(store.getAccessToken(rotated.accessToken)).toBeNull()
            expect(store.rotateRefreshToken(rotated.refreshToken, { clientId: 'client-1' })).toBeNull()
            expect(store.getAccessToken(bystander.accessToken)).not.toBeNull()
        }
    })

    it('gives every code its own grant', () => {
        const first = store.takeCode(store.saveCode({ clientId: 'client-1', userId: 1, params: PARAMS }))
        const second = store.takeCode(store.saveCode({ clientId: 'client-1', userId: 1, params: PARAMS }))
        expect(first.grantId).toEqual(expect.any(String))
        expect(second.grantId).not.toBe(first.grantId)
    })

    it('revokes the current pair when an already rotated refresh token comes again', () => {
        const first = store.issueTokens({ clientId: 'client-1', userId: 4242 })
        const second = store.rotateRefreshToken(first.refreshToken, { clientId: 'client-1' })
        const third = store.rotateRefreshToken(second.refreshToken, { clientId: 'client-1' })
        const bystander = store.issueTokens({ clientId: 'client-1', userId: 4242 })

        expect(store.rotateRefreshToken(first.refreshToken, { clientId: 'client-1' })).toBeNull()
        expect(store.getAccessToken(third.accessToken)).toBeNull()
        expect(store.rotateRefreshToken(third.refreshToken, { clientId: 'client-1' })).toBeNull()
        expect(store.rotateRefreshToken(bystander.refreshToken, { clientId: 'client-1' })).not.toBeNull()
    })

    it('never takes a legitimate rotation chain for a replay', () => {
        let tokens = store.issueTokens({ clientId: 'client-1', userId: 4242 })
        for (let round = 0; round < 5; round += 1) {
            clock += TTL.access * 1000
            tokens = store.rotateRefreshToken(tokens.refreshToken, { clientId: 'client-1' })
            expect(tokens).not.toBeNull()
            expect(store.getAccessToken(tokens.accessToken)).not.toBeNull()
        }
    })

    it('does not revoke on a refused refresh that never rotated: another client, a widened scope, an access token', () => {
        const tokens = store.issueTokens({ clientId: 'client-1', userId: 1, scopes: ['mcp'] })
        expect(store.rotateRefreshToken(tokens.refreshToken, { clientId: 'client-2' })).toBeNull()
        expect(store.rotateRefreshToken(tokens.refreshToken, { clientId: 'client-1', scopes: ['admin'] })).toBeNull()
        expect(store.rotateRefreshToken(tokens.accessToken, { clientId: 'client-1' })).toBeNull()
        expect(store.getAccessToken(tokens.accessToken)).not.toBeNull()
        expect(store.rotateRefreshToken(tokens.refreshToken, { clientId: 'client-1' })).not.toBeNull()
    })

    describe('logs a detected replay', () => {
        let lines

        beforeEach(() => {
            store.close()
            lines = []
            store = createStore({ file, key: KEY, now, log: (line) => lines.push(line) })
        })

        /** Asserts no logged line carries any of these tokens, or their hashes. */
        function expectNoSecrets(...tokens) {
            for (const token of tokens) {
                for (const line of lines) {
                    expect(line).not.toContain(token)
                    expect(line).not.toContain(hashToken(token))
                }
            }
        }

        it('once for a used code, with its client and grant and no code or token', () => {
            const code = store.saveCode({ clientId: 'client-1', userId: 4242, params: PARAMS })
            const { grantId } = store.takeCode(code)
            const tokens = store.issueTokens({ clientId: 'client-1', userId: 4242, grantId })

            expect(store.takeCode(code)).toBeNull()
            expect(lines).toEqual(['replay detected: a used authorization code was sent again; revoked ' +
                `grant ${grantId} of client client-1 (2 tokens)`])
            expectNoSecrets(code, tokens.accessToken, tokens.refreshToken)
        })

        it('once for an already rotated refresh token, with its client and grant and no token', () => {
            const first = store.issueTokens({ clientId: 'client-1', userId: 4242, grantId: 'grant-1' })
            const second = store.rotateRefreshToken(first.refreshToken, { clientId: 'client-1' })

            expect(store.rotateRefreshToken(first.refreshToken, { clientId: 'client-1' })).toBeNull()
            expect(lines).toEqual(['replay detected: an already rotated refresh token was sent again; revoked grant grant-1 of client client-1 (3 tokens)'])
            expectNoSecrets(first.accessToken, first.refreshToken, second.accessToken, second.refreshToken)
        })

        it('never for a code\'s lookup before its use, a legitimate rotation or an unknown code or token', () => {
            const code = store.saveCode({ clientId: 'client-1', userId: 4242, params: PARAMS })
            expect(store.getCode(code)).not.toBeNull()
            const { grantId } = store.takeCode(code)
            const tokens = store.issueTokens({ clientId: 'client-1', userId: 4242, grantId })
            expect(store.rotateRefreshToken(tokens.refreshToken, { clientId: 'client-1' })).not.toBeNull()
            expect(store.rotateRefreshToken('unknown', { clientId: 'client-1' })).toBeNull()
            expect(store.takeCode('unknown')).toBeNull()
            expect(store.getCode('unknown')).toBeNull()
            expect(lines).toEqual([])
        })

        it('keeps the revoke when the logger throws', () => {
            store.close()
            store = createStore({ file, key: KEY, now, log: () => { throw new Error('stderr gone') } })
            const first = store.issueTokens({ clientId: 'client-1', userId: 4242 })
            const second = store.rotateRefreshToken(first.refreshToken, { clientId: 'client-1' })

            expect(store.rotateRefreshToken(first.refreshToken, { clientId: 'client-1' })).toBeNull()
            expect(store.getAccessToken(second.accessToken)).toBeNull()
        })
    })

    it('revokes a token of the same client only', () => {
        const tokens = store.issueTokens({ clientId: 'client-1', userId: 1 })
        expect(store.revokeToken(tokens.accessToken, { clientId: 'client-2' })).toBe(false)
        expect(store.getAccessToken(tokens.accessToken)).not.toBeNull()
        expect(store.revokeToken(tokens.accessToken, { clientId: 'client-1' })).toBe(true)
        expect(store.getAccessToken(tokens.accessToken)).toBeNull()
        expect(store.revokeToken(tokens.refreshToken, { clientId: 'client-1' })).toBe(true)
        expect(store.rotateRefreshToken(tokens.refreshToken, { clientId: 'client-1' })).toBeNull()
        expect(store.revokeToken('unknown', { clientId: 'client-1' })).toBe(false)
    })

    it('revokes the whole grant with its refresh token, and no other grant', () => {
        const tokens = store.issueTokens({ clientId: 'client-1', userId: 1 })
        const rotated = store.rotateRefreshToken(tokens.refreshToken, { clientId: 'client-1' })
        const other = store.issueTokens({ clientId: 'client-1', userId: 1 })
        expect(store.revokeToken(rotated.refreshToken, { clientId: 'client-2' })).toBe(false)
        expect(store.getAccessToken(rotated.accessToken)).not.toBeNull()
        expect(store.revokeToken(rotated.refreshToken, { clientId: 'client-1' })).toBe(true)
        expect(store.getAccessToken(rotated.accessToken)).toBeNull()
        expect(store.rotateRefreshToken(rotated.refreshToken, { clientId: 'client-1' })).toBeNull()
        expect(store.getAccessToken(other.accessToken)).not.toBeNull()
        expect(store.rotateRefreshToken(other.refreshToken, { clientId: 'client-1' })).not.toBeNull()
    })

    it('revokes only the access token itself, leaving its refresh token usable', () => {
        const tokens = store.issueTokens({ clientId: 'client-1', userId: 1 })
        expect(store.revokeToken(tokens.accessToken, { clientId: 'client-1' })).toBe(true)
        const rotated = store.rotateRefreshToken(tokens.refreshToken, { clientId: 'client-1' })
        expect(rotated).not.toBeNull()
        expect(store.getAccessToken(rotated.accessToken)).not.toBeNull()
    })

    it('round-trips a GitHub user with tokens and replaces them on a later login', () => {
        store.saveGithubUser(GITHUB_USER)
        expect(store.getGithubUser(4242)).toEqual({ ...GITHUB_USER, id: '4242' })
        store.saveGithubUser({ id: 4242, login: 'octo', accessToken: 'ghu_second' })
        expect(store.getGithubUser('4242')).toEqual({ id: '4242', login: 'octo', accessToken: 'ghu_second', accessTokenExpiresAt: undefined, refreshToken: undefined, refreshTokenExpiresAt: undefined })
        expect(store.getGithubUser(1)).toBeNull()
    })

    it('fails to read GitHub tokens back under another key', () => {
        store.saveGithubUser(GITHUB_USER)
        // a live grant keeps the user through the purge when the store opens
        store.issueTokens({ clientId: 'client-1', userId: GITHUB_USER.id })
        store.close()
        store = createStore({ file, key: OTHER_KEY, now })
        expect(() => store.getGithubUser(4242)).toThrow(/token key differs/)
    })

    it('writes no plaintext token, code or state into the database file', () => {
        store.saveGithubUser(GITHUB_USER)
        const { state, browserToken } = store.savePending({ clientId: 'client-1', params: PARAMS })
        const code = store.saveCode({ clientId: 'client-1', userId: 4242, params: PARAMS })
        const usedCode = store.saveCode({ clientId: 'client-1', userId: 4242, params: PARAMS })
        store.takeCode(usedCode)
        const tokens = store.issueTokens({ clientId: 'client-1', userId: 4242 })
        const rotated = store.issueTokens({ clientId: 'client-1', userId: 4242 })
        store.rotateRefreshToken(rotated.refreshToken, { clientId: 'client-1' })
        store.close()
        const bytes = databaseBytes()
        expect(bytes).toContain('octo')
        expect(bytes).toContain(hashToken(tokens.accessToken))
        expect(bytes).toContain(hashToken(usedCode))
        expect(bytes).toContain(hashToken(rotated.refreshToken))
        const secrets = [
            GITHUB_USER.accessToken, GITHUB_USER.refreshToken, state, browserToken, code, usedCode,
            tokens.accessToken, tokens.refreshToken, rotated.refreshToken,
        ]
        for (const secret of secrets) {
            expect(bytes).not.toContain(secret)
        }
    })

    it.skipIf(process.platform === 'win32')('creates the database file readable by its owner only', async () => {
        expect((await fs.stat(file)).mode & 0o777).toBe(0o600)
    })

    it('purges expired rows, on demand and when it opens', () => {
        store.savePending({ clientId: 'client-1', params: PARAMS })
        store.saveCode({ clientId: 'client-1', userId: 1, params: PARAMS })
        const tokens = store.issueTokens({ clientId: 'client-1', userId: 1 })
        expect(store.purgeExpired()).toBe(0)
        clock += TTL.access * 1000
        expect(store.purgeExpired()).toBe(3)
        expect(store.rotateRefreshToken(tokens.refreshToken, { clientId: 'client-1' })).not.toBeNull()
        store.close()
        expect(countRows('tokens')).toBe(2)
        expect(countRows('tombstones')).toBe(1)
        clock += TTL.refresh * 1000
        store = createStore({ file, key: KEY, now })
        store.close()
        expect(countRows('tokens')).toBe(0)
        expect(countRows('tombstones')).toBe(0)
    })

    it('keeps a tombstone only as long as the code or token would have lived', () => {
        store.takeCode(store.saveCode({ clientId: 'client-1', userId: 1, params: PARAMS }))
        const tokens = store.issueTokens({ clientId: 'client-1', userId: 1 })
        store.rotateRefreshToken(tokens.refreshToken, { clientId: 'client-1' })
        expect(store.purgeExpired()).toBe(0)
        clock += TTL.code * 1000
        expect(store.purgeExpired()).toBe(1)
        clock += TTL.refresh * 1000
        // the first pair's access token, the rotated pair, the refresh token's tombstone
        expect(store.purgeExpired()).toBe(4)
    })

    it('purges a GitHub user only once no code or token names them', () => {
        const withToken = { ...GITHUB_USER, id: 1, login: 'with-token' }
        const withCode = { ...GITHUB_USER, id: 2, login: 'with-code' }
        const withNothing = { ...GITHUB_USER, id: 3, login: 'with-nothing' }
        for (const user of [withToken, withCode, withNothing]) store.saveGithubUser(user)
        const tokens = store.issueTokens({ clientId: 'client-1', userId: 1 })
        store.saveCode({ clientId: 'client-1', userId: 2, params: PARAMS })

        expect(store.purgeExpired()).toBe(1)
        expect(store.getGithubUser(3)).toBeNull()
        expect(store.getGithubUser(1)?.login).toBe('with-token')
        expect(store.getGithubUser(2)?.login).toBe('with-code')

        // the code expires: it and its user go in the same run
        clock += TTL.code * 1000
        expect(store.purgeExpired()).toBe(2)
        expect(store.getGithubUser(2)).toBeNull()

        // the access token expires, the live refresh token keeps the user
        clock += TTL.access * 1000
        expect(store.purgeExpired()).toBe(1)
        expect(store.getGithubUser(1)?.login).toBe('with-token')

        // a rotation carries the user over to the new pair
        const rotated = store.rotateRefreshToken(tokens.refreshToken, { clientId: 'client-1' })
        expect(rotated).not.toBeNull()
        expect(store.purgeExpired()).toBe(0)

        // the last refresh token expires: tokens, tombstone and user go together
        clock += TTL.refresh * 1000
        expect(store.purgeExpired()).toBe(4)
        expect(countRows('github_users')).toBe(0)
    })

    it('purges a GitHub user whose grant was revoked', () => {
        store.saveGithubUser(GITHUB_USER)
        const tokens = store.issueTokens({ clientId: 'client-1', userId: GITHUB_USER.id })
        expect(store.revokeToken(tokens.refreshToken, { clientId: 'client-1' })).toBe(true)
        expect(store.purgeExpired()).toBe(1)
        expect(store.getGithubUser(GITHUB_USER.id)).toBeNull()
    })
})

describe('schedulePurge', () => {
    beforeEach(() => {
        vi.useFakeTimers()
    })

    afterEach(() => {
        vi.useRealTimers()
    })

    it('purges hourly until stopped, without keeping the process alive', () => {
        const setIntervalSpy = vi.spyOn(globalThis, 'setInterval')
        const fake = { purgeExpired: vi.fn(() => 0) }
        const stop = schedulePurge(fake)
        expect(PURGE_INTERVAL_MS).toBe(60 * 60 * 1000)
        expect(setIntervalSpy.mock.results[0].value.hasRef()).toBe(false)
        vi.advanceTimersByTime(PURGE_INTERVAL_MS - 1)
        expect(fake.purgeExpired).not.toHaveBeenCalled()
        vi.advanceTimersByTime(1)
        expect(fake.purgeExpired).toHaveBeenCalledTimes(1)
        vi.advanceTimersByTime(2 * PURGE_INTERVAL_MS)
        expect(fake.purgeExpired).toHaveBeenCalledTimes(3)
        stop()
        vi.advanceTimersByTime(5 * PURGE_INTERVAL_MS)
        expect(fake.purgeExpired).toHaveBeenCalledTimes(3)
        setIntervalSpy.mockRestore()
    })

    it('logs a failed purge and tries again at the next tick', () => {
        const lines = []
        const fake = { purgeExpired: vi.fn(() => { throw new Error('database is locked') }) }
        const stop = schedulePurge(fake, { intervalMs: 1000, log: (line) => lines.push(line) })
        vi.advanceTimersByTime(2000)
        stop()
        expect(fake.purgeExpired).toHaveBeenCalledTimes(2)
        expect(lines).toEqual([
            'purging the token database failed: database is locked',
            'purging the token database failed: database is locked',
        ])
    })

    it('purges a real store on schedule', () => {
        store.saveGithubUser(GITHUB_USER)
        const stop = schedulePurge(store, { intervalMs: 1000 })
        expect(store.getGithubUser(GITHUB_USER.id)).not.toBeNull()
        vi.advanceTimersByTime(1000)
        stop()
        expect(store.getGithubUser(GITHUB_USER.id)).toBeNull()
    })
})

describe('backupDatabase', () => {
    it('copies the open database, write-ahead log included, into a 0600 file the store opens under the same key', async () => {
        store.saveGithubUser(GITHUB_USER)
        const tokens = store.issueTokens({ clientId: 'client-1', userId: 4242 })
        // a quote in the name: the target is bound, never spliced into the SQL
        const target = path.join(tmp, "it's a backup.sqlite")

        backupDatabase(file, target)

        const { mode } = await fs.stat(target)
        if (process.platform !== 'win32') expect(mode & 0o777).toBe(0o600)
        const copy = createStore({ file: target, key: KEY, now })
        try {
            expect(copy.getGithubUser(4242)).toEqual({ ...GITHUB_USER, id: '4242' })
            expect(copy.getAccessToken(tokens.accessToken)).toMatchObject({ clientId: 'client-1' })
        } finally {
            copy.close()
        }
        // the running store is untouched and goes on writing
        store.saveClient({ client_id: 'after-backup', redirect_uris: [PARAMS.redirectUri] })
        expect(store.getClient('after-backup')).toBeDefined()
    })

    it('refuses an existing target and leaves it as it was', async () => {
        const target = path.join(tmp, 'backup.sqlite')
        await fs.writeFile(target, 'yesterday')

        expect(() => backupDatabase(file, target)).toThrow(`${target} already exists`)
        expect(await fs.readFile(target, 'utf8')).toBe('yesterday')
    })

    it('refuses a missing database and creates no target', () => {
        const target = path.join(tmp, 'backup.sqlite')

        expect(() => backupDatabase(path.join(tmp, 'missing.sqlite'), target)).toThrow('there is no database at')
        expect(existsSync(target)).toBe(false)
    })

    it('removes the target again when the copy fails', async () => {
        const notADatabase = path.join(tmp, 'notes.sqlite')
        await fs.writeFile(notADatabase, 'not a database, just text '.repeat(40))
        const target = path.join(tmp, 'backup.sqlite')

        expect(() => backupDatabase(notADatabase, target)).toThrow(`cannot copy ${notADatabase}`)
        expect(existsSync(target)).toBe(false)
    })

    it('names a target folder that does not exist', () => {
        const target = path.join(tmp, 'no-such-folder', 'backup.sqlite')

        expect(() => backupDatabase(file, target)).toThrow(`cannot create ${target}`)
    })
})
