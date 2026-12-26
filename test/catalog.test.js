import { BUNDLED_STARTERS } from '@nera-static/nera'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { connect, expectDataText, makeRoot, textOf } from './helpers.js'

const REGISTRY_SEARCH = 'https://registry.npmjs.org/-/v1/search'

let env
let mcp
let requests
let answer

/** A registry search hit, shaped like `objects[].package` of /-/v1/search. */
const hit = (name, description = `${name} description`) => ({
    package: {
        name,
        version: '1.0.0',
        description,
        links: { npm: `https://www.npmjs.com/package/${name}` },
    },
    score: { final: 1 },
})

/** What `keywords:<keyword>` returns. */
const REGISTRY = {
    nera: [
        hit('@nera-static/nera'),
        hit('@nera-static/plugin-utils'),
        hit('@nera-static/plugin-tags', 'Tag clouds and tag pages'),
        hit('@nera-static/plugin-sitemap', 'sitemap.xml and robots.txt'),
        hit('@nera-static/starter-blog', 'A ready-to-edit blog'),
        hit('@nera-static/starter-blank'),
        hit('@nera-static/theme-blog'),
        hit('nera-cli'),
    ],
    'nera-plugin': [
        hit('@nera-static/plugin-sitemap', 'sitemap.xml and robots.txt'),
        hit('@nera-static/plugin-utils'),
        hit('@nera-static/plugin-new', 'An official plugin without the `nera` keyword'),
        hit('nera-plugin-emoji', 'Emoji shortcodes'),
    ],
    'nera-starter': [
        hit('@nera-static/starter-blog', 'A ready-to-edit blog'),
        hit('@nera-static/starter-business', 'A small business site in several looks'),
        hit('@acme/nera-starter-shop', 'A shop'),
        hit('nera-starter-docs', 'Documentation site'),
        hit('cool-site', 'Not readable as a starter name'),
    ],
    'nera-theme': [
        hit('@nera-static/theme-blog'),
        hit('@acme/theme-dark'),
        hit('nera-theme-unscoped'),
    ],
}

async function fakeFetch(url) {
    requests.push(url)
    return answer(url)
}

function registryAnswer(url) {
    const text = new URL(url).searchParams.get('text')
    const keyword = text.replace(/^keywords:/, '')
    return { ok: true, status: 200, json: async () => ({ objects: REGISTRY[keyword] ?? [], total: 0 }) }
}

beforeEach(async () => {
    env = makeRoot()
    requests = []
    answer = registryAnswer
    mcp = await connect(env.root, { fetch: fakeFetch })
})

afterEach(async () => {
    await mcp.close()
})

describe('list_plugins', () => {
    it('lists official plugins by bare name first (also those only the kind keyword finds), then third-party ones, without plugin-utils', async () => {
        const result = await mcp.call('list_plugins')
        expect(result.isError).toBeUndefined()
        expect(result.structuredContent.plugins).toEqual([
            expect.objectContaining({ name: 'new', package: '@nera-static/plugin-new', official: true }),
            {
                name: 'sitemap',
                package: '@nera-static/plugin-sitemap',
                version: '1.0.0',
                description: 'sitemap.xml and robots.txt',
                official: true,
                npm: 'https://www.npmjs.com/package/@nera-static/plugin-sitemap',
            },
            expect.objectContaining({ name: 'tags', package: '@nera-static/plugin-tags', official: true }),
            expect.objectContaining({ name: 'nera-plugin-emoji', package: 'nera-plugin-emoji', official: false }),
        ])
        expectDataText(result, 'Found 4 plugins: new, sitemap, tags, nera-plugin-emoji. Pass `name` of an official plugin to add_plugin.')
    })

    it('asks the registry by keyword only (no network beyond the injected fetch)', async () => {
        await mcp.call('list_plugins')
        expect(requests.sort()).toEqual([
            `${REGISTRY_SEARCH}?text=keywords%3Anera&size=250`,
            `${REGISTRY_SEARCH}?text=keywords%3Anera-plugin&size=250`,
        ])
    })

    it('filters by query against name and description', async () => {
        const result = await mcp.call('list_plugins', { query: 'ROBOTS' })
        expect(result.structuredContent.plugins.map((p) => p.name)).toEqual(['sitemap'])
        const none = await mcp.call('list_plugins', { query: 'nothing-like-this' })
        expect(none.structuredContent.plugins).toEqual([])
        expect(textOf(none)).toBe('No plugins found for "nothing-like-this".')
    })
})

describe('list_starters', () => {
    it('keeps only third-party starters create_site reads back as the same package', async () => {
        const result = await mcp.call('list_starters')
        expect(result.structuredContent.starters.map((s) => s.name)).toEqual([
            'blank', 'blog', 'business', '@acme/nera-starter-shop', 'nera-starter-docs',
        ])
        expect(textOf(result)).toMatch(/create_site/)
    })

    it('passes the looks of an official starter through as `variants` and points to create_site\'s `variant`', async () => {
        const result = await mcp.call('list_starters')
        const byName = Object.fromEntries(result.structuredContent.starters.map((s) => [s.name, s]))
        expect(byName.business.variants).toEqual(expect.arrayContaining([{ id: 'werkbank', label: 'Werkbank' }]))
        for (const variant of byName.business.variants) expect(Object.keys(variant).sort()).toEqual(['id', 'label'])
        expect(byName.blank).not.toHaveProperty('variants')
        expect(byName['@acme/nera-starter-shop']).not.toHaveProperty('variants')
        expectDataText(result, 'Found 5 starter kits: blank, blog, business, @acme/nera-starter-shop, nera-starter-docs. ' +
            'Pass `name` as `starter` to create_site; for an entry with `variants`, ask the user which look they want and pass its `id` as `variant`.')
        const { tools } = await mcp.client.listTools()
        expect(tools.find((t) => t.name === 'list_starters').description).toMatch(/`variants`[\s\S]*`variant`/)
        const createSite = tools.find((t) => t.name === 'create_site')
        expect(createSite.description).toMatch(/`variant`/)
        expect(createSite.inputSchema.properties.variant.type).toBe('string')
        expect(createSite.inputSchema.required).not.toContain('variant')
    })
})

describe('list_themes', () => {
    it('lists official themes and scoped third-party themes only', async () => {
        const result = await mcp.call('list_themes')
        expect(result.structuredContent.themes.map((t) => [t.name, t.official])).toEqual([
            ['blog', true],
            ['@acme/theme-dark', false],
        ])
        expectDataText(result, 'Found 2 themes: blog, @acme/theme-dark. Pass `name` as `theme` to create_site.')
    })
})

describe('the local wording', () => {
    it('keeps create_site\'s `theme`, which the hosted wording drops, and names add_plugin without a sign-in', async () => {
        const { tools } = await mcp.client.listTools()
        const description = (name) => tools.find((t) => t.name === name).description
        expect(description('list_starters')).toMatch(/Without a network connection it lists the official starters only\.$/)
        expect(description('list_themes')).toMatch(/takes an entry's `name` as its `theme`\.$/)
        expect(description('list_plugins')).toMatch(/are installed into a site by their `name`\.$/)
    })
})

describe('registry failures', () => {
    it('lists the official starters bundled with the CLI when the registry cannot be reached', async () => {
        answer = async () => { throw new Error('getaddrinfo ENOTFOUND registry.npmjs.org') }
        const result = await mcp.call('list_starters')
        expect(result.isError).toBeUndefined()
        expect(BUNDLED_STARTERS.length).toBeGreaterThan(0)
        const bundled = BUNDLED_STARTERS.map(({ name, package: pkg }) => expect.objectContaining({
            name,
            package: pkg,
            version: null,
            official: true,
        }))
        expect(result.structuredContent.starters).toEqual(bundled)
        expect(textOf(result)).toMatch(/create_site/)
    })

    it('reports an unreachable registry as an isError result for themes and plugins', async () => {
        answer = async () => { throw new Error('getaddrinfo ENOTFOUND registry.npmjs.org') }
        for (const name of ['list_themes', 'list_plugins']) {
            const result = await mcp.call(name)
            expect(result.isError).toBe(true)
            expect(textOf(result)).toMatch(/npm registry could not be reached \(getaddrinfo ENOTFOUND/)
        }
    })

    it('reports an HTTP error as an isError result', async () => {
        answer = async () => ({ ok: false, status: 503, json: async () => ({}) })
        const result = await mcp.call('list_themes')
        expect(result.isError).toBe(true)
        expect(textOf(result)).toMatch(/HTTP 503/)
    })

    it('reports an unexpected answer as an isError result', async () => {
        answer = async () => ({ ok: true, status: 200, json: async () => ({ results: [] }) })
        const result = await mcp.call('list_plugins')
        expect(result.isError).toBe(true)
        expect(textOf(result)).toMatch(/unexpected search result/)
    })
})
