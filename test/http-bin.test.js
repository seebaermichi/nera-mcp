import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import { createServer } from 'node:net'
import path from 'node:path'
import { tempDir } from '@nera-static/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import pkg from '../package.json' with { type: 'json' }
import { HOSTED_ENV, hasNodeSqlite, HostedConfigError, parsePort, parseTrustProxy, readHostedConfig } from '../src/hosted/config.js'
import { createStore } from '../src/hosted/store.js'

const BIN = path.join(import.meta.dirname, '..', 'bin', 'nera-mcp.js')
const EXIT_MS = 15000

const ISSUER = 'http://localhost:9999'
const TOKEN_KEY = Buffer.alloc(32, 9).toString('base64')
const CLIENT_SECRET = 'github-app-secret-do-not-log'

/** Every secret the bin gets; none of them may ever reach its output. */
const SECRETS = [TOKEN_KEY, CLIENT_SECRET]

/** A complete hosted configuration, with the database in `dir`. */
function hostedEnv(dir) {
    return {
        NERA_MCP_ISSUER: ISSUER,
        NERA_MCP_DB: path.join(dir, 'mcp.sqlite'),
        NERA_MCP_TOKEN_KEY: TOKEN_KEY,
        NERA_MCP_GITHUB_CLIENT_ID: 'Iv1.nera-test',
        NERA_MCP_GITHUB_CLIENT_SECRET: CLIENT_SECRET,
    }
}

/**
 * Starts the bin with `args` and `env` only (plus PATH), so no NERA_MCP_*
 * value of the developer's shell leaks in. `listening` resolves with the port
 * once the bin says it listens; `exited` with the exit code.
 */
function startBin(args, env = {}) {
    const child = spawn(process.execPath, [BIN, ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH, ...env } })
    const out = { stdout: '', stderr: '' }
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { out.stdout += chunk })
    const listening = new Promise((resolve) => {
        child.stderr.on('data', (chunk) => {
            out.stderr += chunk
            const port = out.stderr.match(/listening on .+:(\d+)\n/)?.[1]
            if (port) resolve(Number(port))
        })
    })
    const exited = new Promise((resolve) => child.on('close', (code) => resolve(code)))
    return { child, out, listening, exited }
}

/** A port something else already listens on, and a function that frees it. */
async function occupiedPort() {
    const blocker = createServer()
    await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve))
    return { port: blocker.address().port, close: () => new Promise((resolve) => blocker.close(resolve)) }
}

describe('bin/nera-mcp.js --http', () => {
    let dir
    let bin

    beforeEach(async () => {
        dir = tempDir('nera-mcp-http-')
    })

    afterEach(async () => {
        if (bin && bin.child.exitCode === null && bin.child.signalCode === null) {
            bin.child.kill('SIGKILL')
            await bin.exited
        }
        bin = undefined
    })

    it('serves the OAuth metadata, guards /mcp, and exits 0 on SIGTERM without logging a secret', async () => {
        bin = startBin(['--http', '--port', '0', '--trust-proxy', 'loopback'], hostedEnv(dir))
        const port = await bin.listening
        const base = `http://127.0.0.1:${port}`

        const metadata = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json()
        expect(metadata.issuer).toBe(`${ISSUER}/`)
        expect(metadata.registration_endpoint).toBe(`${ISSUER}/register`)
        expect(metadata.code_challenge_methods_supported).toEqual(['S256'])
        const resource = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json()
        expect(resource.resource).toBe(`${ISSUER}/mcp`)

        const registered = await fetch(`${base}/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], token_endpoint_auth_method: 'none' }),
        })
        expect(registered.status).toBe(201)

        const unauthorized = await fetch(`${base}/mcp`, { method: 'POST', headers: { Authorization: 'Bearer not-a-token' } })
        expect(unauthorized.status).toBe(401)
        expect(unauthorized.headers.get('www-authenticate')).toContain(`resource_metadata="${ISSUER}/.well-known/oauth-protected-resource/mcp"`)

        bin.child.kill('SIGTERM')

        expect(await bin.exited).toBe(0)
        expect(bin.out.stderr).toContain(`nera-mcp ${pkg.version}: hosted mode for ${ISSUER}, ` +
            `listening on 127.0.0.1:${port}`)
        expect(bin.out.stdout).toBe('')
        for (const secret of [...SECRETS, 'not-a-token']) expect(bin.out.stderr).not.toContain(secret)
        const { mode } = await fs.stat(path.join(dir, 'mcp.sqlite'))
        if (process.platform !== 'win32') expect(mode & 0o777).toBe(0o600)
    }, EXIT_MS)

    it('exits 1 and names every missing variable when the environment is empty', async () => {
        bin = startBin(['--http'])

        expect(await bin.exited).toBe(1)
        for (const name of Object.keys(HOSTED_ENV)) expect(bin.out.stderr).toContain(name)
        expect(bin.out.stdout).toBe('')
    }, EXIT_MS)

    it('names only the missing variable and quotes no value of the others', async () => {
        const env = hostedEnv(dir)
        delete env.NERA_MCP_ISSUER
        bin = startBin(['--http'], env)

        expect(await bin.exited).toBe(1)
        expect(bin.out.stderr).toContain('NERA_MCP_ISSUER')
        expect(bin.out.stderr).not.toContain('NERA_MCP_DB')
        for (const secret of SECRETS) expect(bin.out.stderr).not.toContain(secret)
    }, EXIT_MS)

    it('exits 1 on a legal page URL that is not https, naming the variable', async () => {
        bin = startBin(['--http', '--port', '0'], { ...hostedEnv(dir), NERA_MCP_TERMS_URL: 'http://nera-pro.app/terms' })

        expect(await bin.exited).toBe(1)
        expect(bin.out.stderr).toContain('NERA_MCP_TERMS_URL must be an https URL')
        expect(bin.out.stderr).not.toContain('http://nera-pro.app/terms')
        expect(bin.out.stdout).toBe('')
    }, EXIT_MS)

    it('links the configured legal pages on the consent page', async () => {
        const imprint = 'https://nera-pro.app/imprint'
        bin = startBin(['--http', '--port', '0'], { ...hostedEnv(dir), NERA_MCP_IMPRINT_URL: imprint })
        const base = `http://127.0.0.1:${await bin.listening}`
        const redirectUri = 'https://claude.ai/api/mcp/auth_callback'
        const registered = await fetch(`${base}/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ client_name: 'Claude', redirect_uris: [redirectUri], token_endpoint_auth_method: 'none' }),
        })
        const { client_id: clientId } = await registered.json()
        const query = new URLSearchParams({
            response_type: 'code', client_id: clientId, redirect_uri: redirectUri,
            code_challenge: 'x'.repeat(43), code_challenge_method: 'S256', state: 's',
        })

        const page = await fetch(`${base}/authorize?${query}`, { redirect: 'manual' })

        expect(page.status).toBe(200)
        const html = await page.text()
        expect(html).toContain(`<footer>\n<a href="${imprint}">Imprint</a>\n</footer>`)
        bin.child.kill('SIGTERM')
        expect(await bin.exited).toBe(0)
    }, EXIT_MS)

    it('serves NERA_MCP_OPENAI_CHALLENGE at /.well-known/openai-apps-challenge, trimmed', async () => {
        bin = startBin(['--http', '--port', '0'], { ...hostedEnv(dir), NERA_MCP_OPENAI_CHALLENGE: ' oai-token-123 \n' })
        const base = `http://127.0.0.1:${await bin.listening}`

        const response = await fetch(`${base}/.well-known/openai-apps-challenge`)

        expect(response.status).toBe(200)
        expect(await response.text()).toBe('oai-token-123')
        bin.child.kill('SIGTERM')
        expect(await bin.exited).toBe(0)
    }, EXIT_MS)

    it('exits 1 on a malformed NERA_MCP_OPENAI_CHALLENGE, naming the variable without quoting it', async () => {
        bin = startBin(['--http', '--port', '0'], { ...hostedEnv(dir), NERA_MCP_OPENAI_CHALLENGE: 'secret token' })

        expect(await bin.exited).toBe(1)
        expect(bin.out.stderr).toContain('NERA_MCP_OPENAI_CHALLENGE must be the token OpenAI shows')
        expect(bin.out.stderr).not.toContain('secret token')
        expect(bin.out.stdout).toBe('')
    }, EXIT_MS)

    it('exits 1 on a token key of the wrong size, without quoting it', async () => {
        const badKey = 'c2hvcnQta2V5'
        bin = startBin(['--http', '--port', '0'], { ...hostedEnv(dir), NERA_MCP_TOKEN_KEY: badKey })

        expect(await bin.exited).toBe(1)
        expect(bin.out.stderr).toContain('The token key must be 32 bytes')
        expect(bin.out.stderr).not.toContain(badKey)
        expect(bin.out.stderr).not.toContain(CLIENT_SECRET)
    }, EXIT_MS)

    it('exits 1 on a plain-http issuer that is not localhost', async () => {
        bin = startBin(['--http', '--port', '0'], { ...hostedEnv(dir), NERA_MCP_ISSUER: 'http://mcp.example.org' })

        expect(await bin.exited).toBe(1)
        expect(bin.out.stderr).toContain('cannot start the hosted mode')
        expect(bin.out.stderr).toMatch(/HTTPS/i)
    }, EXIT_MS)

    it('exits 1 when the port is taken', async () => {
        const blocker = await occupiedPort()
        try {
            bin = startBin(['--http', '--port', String(blocker.port)], hostedEnv(dir))

            expect(await bin.exited).toBe(1)
            expect(bin.out.stderr).toContain(`cannot listen on 127.0.0.1:${blocker.port}`)
        } finally {
            await blocker.close()
        }
    }, EXIT_MS)

    it('exits 1 on --root together with --http', async () => {
        bin = startBin(['--http', '--root', dir], hostedEnv(dir))

        expect(await bin.exited).toBe(1)
        expect(bin.out.stderr).toContain('--root is for the stdio mode only')
        expect(bin.out.stdout).toBe('')
    }, EXIT_MS)

    it('exits 1 on a port that is not a number', async () => {
        bin = startBin(['--http', '--port', 'eighty'], hostedEnv(dir))

        expect(await bin.exited).toBe(1)
        expect(bin.out.stderr).toContain('--port must be a number from 0 to 65535 (got eighty)')
    }, EXIT_MS)
})

describe('bin/nera-mcp.js --backup', () => {
    let dir
    let db
    let bin

    beforeEach(async () => {
        dir = tempDir('nera-mcp-backup-')
        db = path.join(dir, 'mcp.sqlite')
        const store = createStore({ file: db, key: TOKEN_KEY })
        store.saveClient({ client_id: 'client-1', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] })
        store.close()
    })

    afterEach(async () => {
        if (bin && bin.child.exitCode === null && bin.child.signalCode === null) {
            bin.child.kill('SIGKILL')
            await bin.exited
        }
        bin = undefined
    })

    it('copies NERA_MCP_DB to a new file, exits 0 and says so on stderr only', async () => {
        const target = path.join(dir, 'backup.sqlite')
        bin = startBin(['--backup', target], { NERA_MCP_DB: db })

        expect(await bin.exited).toBe(0)
        expect(bin.out.stdout).toBe('')
        expect(bin.out.stderr).toContain(`nera-mcp: backed up ${db} to ${target}`)
        const copy = createStore({ file: target, key: TOKEN_KEY })
        try {
            expect(copy.getClient('client-1')).toMatchObject({ client_id: 'client-1' })
        } finally {
            copy.close()
        }
    }, EXIT_MS)

    it('reads only NERA_MCP_DB and never prints the other settings', async () => {
        bin = startBin(['--backup', path.join(dir, 'backup.sqlite')], hostedEnv(dir))

        expect(await bin.exited).toBe(0)
        for (const secret of SECRETS) expect(bin.out.stderr).not.toContain(secret)
    }, EXIT_MS)

    it('exits 1 on an existing target and leaves it as it was', async () => {
        const target = path.join(dir, 'backup.sqlite')
        await fs.writeFile(target, 'yesterday')
        bin = startBin(['--backup', target], { NERA_MCP_DB: db })

        expect(await bin.exited).toBe(1)
        expect(bin.out.stderr).toContain(`backup failed: ${target} already exists`)
        expect(await fs.readFile(target, 'utf8')).toBe('yesterday')
    }, EXIT_MS)

    it('exits 1 without NERA_MCP_DB', async () => {
        bin = startBin(['--backup', path.join(dir, 'backup.sqlite')])

        expect(await bin.exited).toBe(1)
        expect(bin.out.stderr).toContain('--backup needs the environment variable NERA_MCP_DB')
    }, EXIT_MS)

    it('exits 1 when NERA_MCP_DB names no file', async () => {
        bin = startBin(['--backup', path.join(dir, 'backup.sqlite')], { NERA_MCP_DB: path.join(dir, 'missing.sqlite') })

        expect(await bin.exited).toBe(1)
        expect(bin.out.stderr).toContain('backup failed: there is no database at')
    }, EXIT_MS)

    it('exits 1 on an empty file name', async () => {
        bin = startBin(['--backup', ' '], { NERA_MCP_DB: db })

        expect(await bin.exited).toBe(1)
        expect(bin.out.stderr).toContain('--backup needs a file name')
    }, EXIT_MS)

    it.each([
        [['--http'], '--http'],
        [['--root', '.'], '--root'],
        [['--port', '8080'], '--port'],
        [['--http', '--trust-proxy', 'loopback'], '--http, --trust-proxy'],
    ])('exits 1 on --backup together with %j', async (extra, named) => {
        const target = path.join(dir, 'backup.sqlite')
        bin = startBin(['--backup', target, ...extra], hostedEnv(dir))

        expect(await bin.exited).toBe(1)
        expect(bin.out.stderr).toContain(`--backup runs on its own: leave out ${named}.`)
        expect(bin.out.stdout).toBe('')
        await expect(fs.access(target)).rejects.toThrow()
    }, EXIT_MS)
})

describe('hasNodeSqlite', () => {
    it.each([
        ['22.12.0', false],
        ['22.13.0', true],
        ['22.22.0', true],
        ['23.3.0', false],
        ['23.4.0', true],
        ['24.0.0', true],
        ['25.2.1', true],
        ['20.19.0', false],
        ['21.9.0', false],
    ])('%s → %s', (version, expected) => {
        expect(hasNodeSqlite(version)).toBe(expected)
    })
})

describe('readHostedConfig', () => {
    it('returns the trimmed values', () => {
        const env = hostedEnv('/srv')
        expect(readHostedConfig({ ...env, NERA_MCP_ISSUER: ` ${ISSUER} ` })).toEqual({
            issuer: ISSUER,
            db: env.NERA_MCP_DB,
            tokenKey: TOKEN_KEY,
            githubClientId: 'Iv1.nera-test',
            githubClientSecret: CLIENT_SECRET,
            legal: {},
            openaiChallenge: undefined,
        })
    })

    it('reads OpenAI\'s domain-check token, trimmed, and leaves a blank one out', () => {
        expect(readHostedConfig({ ...hostedEnv('/srv'), NERA_MCP_OPENAI_CHALLENGE: ' abc_DEF-123.~ ' }).openaiChallenge).toBe('abc_DEF-123.~')
        expect(readHostedConfig({ ...hostedEnv('/srv'), NERA_MCP_OPENAI_CHALLENGE: '  ' }).openaiChallenge).toBeUndefined()
    })

    it.each([
        ['a space', 'abc def'],
        ['a line break inside', 'abc\ndef'],
        ['a non-ASCII character', 'abcä'],
        ['a control character', 'abc\u0007'],
    ])('refuses a domain-check token with %s, naming the variable', (_, value) => {
        const read = () => readHostedConfig({ ...hostedEnv('/srv'), NERA_MCP_OPENAI_CHALLENGE: value })
        expect(read).toThrow(HostedConfigError)
        expect(read).toThrow(/^NERA_MCP_OPENAI_CHALLENGE must be the token OpenAI shows/)
        expect(read).not.toThrow(value)
    })

    it('reads the legal pages\' URLs, trimmed, and leaves out the blank ones', () => {
        const env = {
            ...hostedEnv('/srv'),
            NERA_MCP_IMPRINT_URL: ' https://nera-pro.app/imprint ',
            NERA_MCP_PRIVACY_URL: '  ',
            NERA_MCP_TERMS_URL: 'https://nera-pro.app/mcp/terms',
        }
        expect(readHostedConfig(env).legal).toEqual({
            imprint: 'https://nera-pro.app/imprint',
            terms: 'https://nera-pro.app/mcp/terms',
        })
    })

    it.each([
        ['NERA_MCP_IMPRINT_URL', 'http://nera-pro.app/imprint'],
        ['NERA_MCP_PRIVACY_URL', 'javascript:alert(1)'],
        ['NERA_MCP_TERMS_URL', 'legal.example/terms'],
    ])('refuses %s = %s: only https', (name, value) => {
        const read = () => readHostedConfig({ ...hostedEnv('/srv'), [name]: value })
        expect(read).toThrow(HostedConfigError)
        expect(read).toThrow(new RegExp(`^${name} must be an https URL`))
        expect(read).not.toThrow(value)
    })

    it('treats a blank value as missing', () => {
        expect(() => readHostedConfig({ ...hostedEnv('/srv'), NERA_MCP_GITHUB_CLIENT_SECRET: '  ' })).toThrow(HostedConfigError)
        expect(() => readHostedConfig({ ...hostedEnv('/srv'), NERA_MCP_GITHUB_CLIENT_SECRET: '  ' })).toThrow(/NERA_MCP_GITHUB_CLIENT_SECRET/)
    })
})

describe('parseTrustProxy and parsePort', () => {
    it('trusts no proxy by default, a number of hops, or named addresses', () => {
        expect(parseTrustProxy(undefined)).toBe(false)
        expect(parseTrustProxy('1')).toBe(1)
        expect(parseTrustProxy('loopback')).toBe('loopback')
        expect(() => parseTrustProxy(' ')).toThrow(HostedConfigError)
    })

    it('accepts 0 to 65535 and falls back when absent', () => {
        expect(parsePort(undefined, 8080)).toBe(8080)
        expect(parsePort('0', 8080)).toBe(0)
        expect(parsePort('65535', 8080)).toBe(65535)
        expect(() => parsePort('65536', 8080)).toThrow(HostedConfigError)
        expect(() => parsePort('-1', 8080)).toThrow(HostedConfigError)
    })
})
