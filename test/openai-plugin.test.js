import fs from 'node:fs/promises'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createOAuthMetadata } from '@modelcontextprotocol/sdk/server/auth/router.js'
import { tempDir } from '@nera-static/test-utils'
import { strFromU8, unzipSync } from 'fflate'
import { beforeAll, describe, expect, it } from 'vitest'
import pkg from '../package.json' with { type: 'json' }
import {
    ENTRIES, HOSTED_ORIGIN, ICON, ICON_ENTRY, OUTPUT_DIR, buildOpenAiPlugin, pluginManifest, pluginZipName, readSource,
} from '../scripts/build-openai-plugin.js'
import { MCP_PATH } from '../src/hosted/app.js'
import { createHostedServer } from '../src/hosted/mcp.js'
import { pngSize } from './helpers.js'

// OpenAI's limits for a plugin submission (developers.openai.com/plugins/
// build/plugins and deploy/submission, read 2026-12-11).
const LIMITS = {
    name: 64, description: 4000, displayName: 30, shortDescription: 30, longDescription: 4000,
    developerName: 80, url: 1024, defaultPrompts: 3, defaultPrompt: 128, keywords: 25, iconMin: 48,
}
const URL_FIELDS = ['websiteURL', 'supportURL', 'privacyPolicyURL', 'termsOfServiceURL']

let source
let mcp
let ui
let testCases

beforeAll(async () => {
    source = await readSource('plugin.json')
    mcp = await readSource('mcp.json')
    ui = source.extensions['com.openai'].interface
    testCases = source.extensions['com.openai'].review.test_cases
})

/** The names of every tool the hosted server offers a signed-in user. */
async function hostedToolNames() {
    const server = createHostedServer({
        fetch: async () => new Response('offline', { status: 503 }),
        userId: 'reviewer',
        githubToken: async () => 'unused',
    })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'nera-mcp-test', version: '0.0.0' })
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    try {
        const { tools } = await client.listTools()
        return tools.map((tool) => tool.name)
    } finally {
        await client.close()
    }
}

/** Every key of a JSON value, at any depth. */
function allKeys(value) {
    if (Array.isArray(value)) return value.flatMap(allKeys)
    if (value && typeof value === 'object') {
        return Object.entries(value).flatMap(([key, child]) => [key, ...allKeys(child)])
    }
    return []
}

describe('plugin.json', () => {
    it('is an Agent Plugins manifest with a stable kebab-case name and leaves the version to package.json', () => {
        expect(source.$schema).toBe('https://agent-plugins.org/schemas/1.0.0/plugin.schema.json')
        expect(source.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
        expect(source.name.length).toBeLessThanOrEqual(LIMITS.name)
        expect(source).not.toHaveProperty('version')
        expect(pluginManifest(source, pkg).version).toBe(pkg.version)
        expect(Object.keys(pluginManifest(source, pkg)).slice(0, 3)).toEqual(['$schema', 'name', 'version'])
    })

    it('keeps every text within OpenAI\'s limits', () => {
        expect(source.description.length).toBeLessThanOrEqual(LIMITS.description)
        expect(ui.displayName.length).toBeLessThanOrEqual(LIMITS.displayName)
        expect(ui.shortDescription.length).toBeLessThanOrEqual(LIMITS.shortDescription)
        expect(ui.longDescription.length).toBeLessThanOrEqual(LIMITS.longDescription)
        expect(ui.developerName.length).toBeLessThanOrEqual(LIMITS.developerName)
        expect(ui.category).toEqual(expect.any(String))
        expect(source.keywords.length).toBeLessThanOrEqual(LIMITS.keywords)
        expect(ui.defaultPrompt.length).toBeLessThanOrEqual(LIMITS.defaultPrompts)
        expect(new Set(ui.defaultPrompt).size).toBe(ui.defaultPrompt.length)
        for (const prompt of ui.defaultPrompt) {
            expect(prompt.length).toBeLessThanOrEqual(LIMITS.defaultPrompt)
            expect(prompt).not.toContain('@')
        }
    })

    it('names no protocol, no "plugin" suffix, no price and no endorsement in its texts', () => {
        const texts = [source.description, ui.displayName, ui.shortDescription, ui.longDescription, ...ui.defaultPrompt]
        for (const text of texts) {
            expect(text).not.toMatch(/\bMCP\b|plugin|OpenAI|price|pricing|free|\$|€/i)
        }
    })

    it('has the four public URLs MCP review needs, as https without credentials', () => {
        for (const field of URL_FIELDS) {
            const url = new URL(ui[field])
            expect(url.protocol, field).toBe('https:')
            expect(url.username + url.password, field).toBe('')
            expect(ui[field].length, field).toBeLessThanOrEqual(LIMITS.url)
        }
        expect(ui.supportURL).toBe(pkg.bugs.url)
    })

    it('points its logo at the icon the ZIP carries, a square PNG of at least 48 px', async () => {
        expect(ui.logo).toBe(`./${ICON_ENTRY}`)
        const size = pngSize(await fs.readFile(ICON))
        expect(size.width).toBe(size.height)
        expect(size.width).toBeGreaterThanOrEqual(LIMITS.iconMin)
    })

    it('carries no credentials or reviewer instructions, which the ZIP may not hold', () => {
        const keys = allKeys(source)
        expect(keys).not.toContain('test_credentials')
        expect(keys).not.toContain('reviewer_instructions')
        expect(keys).not.toContain('hooks')
        expect(keys).not.toContain('apps')
    })
})

describe('the review test cases', () => {
    it('are exactly five positive and three negative cases with their required fields', () => {
        expect(testCases.positive).toHaveLength(5)
        expect(testCases.negative).toHaveLength(3)
        for (const test of testCases.positive) {
            expect(Object.keys(test).sort()).toEqual(['description', 'expected_behavior', 'prompt', 'tools_triggered'])
            for (const value of Object.values(test)) expect(value).toEqual(expect.stringMatching(/\S/))
            expect(test.description.length).toBeLessThanOrEqual(LIMITS.description)
        }
        for (const test of testCases.negative) {
            expect(Object.keys(test).sort()).toEqual(['description', 'prompt'])
        }
    })

    it('name only tools the hosted server offers', async () => {
        const offered = await hostedToolNames()
        for (const test of testCases.positive) {
            const named = test.tools_triggered.split(',').map((name) => name.trim())
            expect(offered, test.prompt).toEqual(expect.arrayContaining(named))
        }
    })
})

describe('mcp.json', () => {
    it('names exactly one Streamable HTTP server: the hosted one at its MCP path', () => {
        expect(mcp.$schema).toBe('https://agent-plugins.org/schemas/1.0.0/mcp.schema.json')
        const servers = Object.values(mcp.mcpServers)
        expect(servers).toHaveLength(1)
        expect(servers[0].type).toBe('streamable-http')
        expect(servers[0].url).toBe(`${HOSTED_ORIGIN}${MCP_PATH}`)
        expect(servers[0]).not.toHaveProperty('headers')
    })

    it('signs in by OAuth with DCR at the endpoints the hosted server publishes', () => {
        const [server] = Object.values(mcp.mcpServers)
        const auth = server.extensions['com.openai'].auth
        // the endpoints mcpAuthRouter serves and lists in its RFC 8414 metadata
        const metadata = createOAuthMetadata({
            issuerUrl: new URL(HOSTED_ORIGIN),
            provider: { clientsStore: { registerClient() {} } },
        })
        expect(auth).toEqual({
            type: 'oauth',
            authorizationUrl: metadata.authorization_endpoint,
            tokenUrl: metadata.token_endpoint,
            registrationUrl: metadata.registration_endpoint,
            client: { mode: 'dcr' },
        })
    })
})

describe('npm run openai-plugin', () => {
    it('writes dist/nera-openai-plugin-<version>.zip, which npm never ships', () => {
        expect(pluginZipName(pkg)).toBe(`nera-openai-plugin-${pkg.version}.zip`)
        expect(path.basename(OUTPUT_DIR)).toBe('dist')
        expect(pkg.files).not.toContain('dist')
        expect(pkg.files).not.toContain('directory')
        expect(pkg.scripts['openai-plugin']).toBe('node scripts/build-openai-plugin.js')
    })

    it('builds a ZIP with exactly the manifests and the icon, plugin.json carrying the package version', async () => {
        const output = await buildOpenAiPlugin({ outputDir: tempDir('nera-openai-plugin-') })
        expect(path.basename(output)).toBe(pluginZipName(pkg))
        const entries = unzipSync(new Uint8Array(await fs.readFile(output)))
        expect(Object.keys(entries)).toEqual([...ENTRIES])
        expect(JSON.parse(strFromU8(entries['plugin.json']))).toEqual(pluginManifest(source, pkg))
        expect(JSON.parse(strFromU8(entries['mcp.json']))).toEqual(mcp)
        expect(Buffer.from(entries[ICON_ENTRY]).equals(await fs.readFile(ICON))).toBe(true)
    })
})
