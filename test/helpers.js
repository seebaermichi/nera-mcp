import { spawn as nodeSpawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { tempDir, writeFiles } from '@nera-static/test-utils'
import { expect } from 'vitest'
import { createServer } from '../src/server.js'

export const SITE_PACKAGE = JSON.stringify({
    name: 'my-site',
    private: true,
    type: 'module',
    dependencies: {
        '@nera-static/nera': '^1.23.0',
        '@nera-static/plugin-navigation': '^2.0.0',
        '@nera-static/plugin-utils': '^1.0.0',
    },
})

/** The files of a minimal Nera site, as `nera new` would leave them. */
export function siteFiles() {
    return {
        'package.json': SITE_PACKAGE,
        'config/app.yaml': 'title: My site\nlang: en\n',
        'pages/index.md': '---\nlayout: pages/default.pug\ntitle: Home\n---\n# Welcome\n',
        'theme/views/pages/default.pug': 'p= meta.title\n',
    }
}

/**
 * A `tempDir` holding `root/` (the server's root, with one site in
 * `root/site/`) and `outside/` next to it (for escape tests). Removed after
 * the test file, as every `tempDir` is.
 *
 * @returns {{ tmp: string, root: string, site: string, outside: string }} real paths
 */
export function makeRoot() {
    const tmp = tempDir('nera-mcp-')
    const root = path.join(tmp, 'root')
    const outside = path.join(tmp, 'outside')
    writeFiles(path.join(root, 'site'), siteFiles())
    writeFiles(outside, { 'secret.txt': 'secret', 'pages/secret.md': '---\nlayout: x\n---\nsecret\n' })
    return { tmp, root, site: path.join(root, 'site'), outside }
}

/**
 * A real MCP client connected to `createServer({ root, … })` over the SDK's
 * in-memory transport.
 *
 * @returns {Promise<{ client: Client, server: import('@modelcontextprotocol/sdk/server/mcp.js').McpServer, call: (name: string, args?: object) => Promise<object>, close: () => Promise<void> }>}
 */
export async function connect(root, options = {}) {
    const server = await createServer({
        root,
        runner: options.runner ?? (async () => { throw new Error('runner not expected in this test') }),
        createSite: options.createSite,
        addPlugin: options.addPlugin,
        fetch: options.fetch ?? (async () => { throw new Error('fetch not expected in this test') }),
        docsFile: options.docsFile,
        processes: options.processes,
        timing: options.timing,
    })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'nera-mcp-test', version: '0.0.0' })
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    return {
        client,
        server,
        call: (name, args = {}) => client.callTool({ name, arguments: args }),
        close: async () => {
            await client.close()
            await server.close()
        },
    }
}

/** The text of a tool result (its first content item). */
export function textOf(result) {
    return result.content?.[0]?.text ?? ''
}

/**
 * Expects a result whose text is `sentence`, a blank line, then the whole
 * `structuredContent` as JSON: a client may hand the model the text alone.
 */
export function expectDataText(result, sentence) {
    const start = `${sentence}\n\n`
    const text = textOf(result)
    expect(text.slice(0, start.length)).toBe(start)
    expect(JSON.parse(text.slice(start.length))).toEqual(result.structuredContent)
}

/** Expects `result` to be a tool error whose text matches `pattern`. */
export function expectError(result, pattern) {
    expect(result.isError).toBe(true)
    expect(textOf(result)).toMatch(pattern)
}

/**
 * A `spawn` for tests that fake Windows: `taskkill` is recorded instead of
 * run, and ends the target with SIGKILL as the real one would (the target is
 * a POSIX child here, so its own children are not reached); everything else
 * is spawned for real. `taskkill: 'error'` makes it fail to start (an `error`
 * event), `'throw'` makes `spawn` itself throw. `children` holds the pid of
 * every real child it started, in order — known from the spawn, so a test
 * never has to wait for the child to print it.
 *
 * @param {{ taskkill?: 'kill'|'error'|'throw' }} [options]
 * @returns {{ spawn: typeof nodeSpawn, taskkills: Array<{ file: string, args: string[], options: object }>, children: number[] }}
 */
export function fakeWindowsSpawn({ taskkill = 'kill' } = {}) {
    const taskkills = []
    const children = []
    const spawn = (file, args, options) => {
        if (!/taskkill(\.exe)?$/i.test(file)) {
            const child = nodeSpawn(file, args, options)
            children.push(child.pid)
            return child
        }
        taskkills.push({ file, args, options })
        if (taskkill === 'throw') throw new Error('spawn taskkill ENOENT')
        const fake = new EventEmitter()
        setImmediate(() => {
            if (taskkill === 'error') {
                fake.emit('error', new Error('spawn taskkill ENOENT'))
                return
            }
            try {
                process.kill(Number(args[1]), 'SIGKILL')
            } catch {
                // gone already: the real taskkill exits non-zero then
            }
            fake.emit('exit', 0)
        })
        return fake
    }
    return { spawn, taskkills, children }
}

/** The eight bytes every PNG file starts with. */
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/**
 * The size of a PNG, read from its IHDR chunk (no image library needed);
 * `null` when the bytes are not a PNG.
 *
 * @param {Buffer} bytes
 * @returns {{ width: number, height: number } | null}
 */
export function pngSize(bytes) {
    if (bytes.length < 24 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)
        || bytes.toString('ascii', 12, 16) !== 'IHDR') {
        return null
    }
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}
