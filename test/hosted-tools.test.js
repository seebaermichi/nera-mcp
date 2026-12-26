import fs from 'node:fs'
import os from 'node:os'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { tempDir, writeFiles } from '@nera-static/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHostedServer } from '../src/hosted/mcp.js'
import { SignInRequiredError } from '../src/hosted/provider.js'
import { createRepoClient } from '../src/hosted/repo.js'
import { repoFolder, treeFolders } from '../src/hosted/tools/read.js'
import { API, connectHosted, fakeGitHub } from './helpers/fake-github.js'
import { expectDataText, expectError, SITE_PACKAGE, textOf } from './helpers.js'

/** Wording that instructs the model or points it to another tool, which Anthropic's directory refuses in a description. */
const INSTRUCTION = new RegExp([
    String.raw`\bcall (list_|get_|read_|write_|delete_|create_|validate|publish|preview|build|add_plugin)`,
    'ask the user', 'afterwards', 'say so to the user', 'show the user', String.raw`instead\b`,
    String.raw`\bthen (validate|publish|build)`,
].join('|'), 'i')

const SITE = 'octo/site'
const USER = 'user-1'

/** A Nera site's files, as `nera new` leaves them. */
const SITE_FILES = {
    'package.json': SITE_PACKAGE,
    'config/app.yaml': 'name: My site\nlang: en\n',
    'pages/index.md': '---\nlayout: pages/default.pug\ntitle: Home\n---\n\n# Welcome\n',
    'pages/blog/first.md': '---\nlayout: pages/post.pug\ntitle: First\n---\nHello\n',
    'theme/views/pages/default.pug': 'p= meta.title\n',
    'assets/logo.png': '\u0089PNG\r\n\u001a\n\u0000\u0000',
}

let github
let session

/** A client signed in as `USER`; see `connectHosted`. */
const connect = (options = {}) => connectHosted(github, { userId: USER, ...options })

beforeEach(async () => {
    github = fakeGitHub()
    github.addRepo(SITE, SITE_FILES)
    session = await connect()
})

afterEach(async () => {
    await session.close()
})

describe('registration', () => {
    it('offers create_site, add_plugin and the read, write, validate, publish and preview tools next to the catalog tools when a user is bound', async () => {
        const { tools } = await session.client.listTools()
        expect(tools.map((tool) => tool.name).sort()).toEqual([
            'add_plugin', 'create_site', 'delete_page', 'get_site', 'list_plugins', 'list_sites', 'list_starters', 'list_themes', 'preview', 'publish', 'read_file', 'read_page', 'validate', 'write_file', 'write_page',
        ])
    })

    it('gives every tool a title and all three hints as explicit booleans, as the directories check them', async () => {
        // [readOnlyHint, destructiveHint, openWorldHint], written from the plan's D1
        const READ = [true, false, false]
        const CATALOG = [true, false, true]
        const WRITE = [false, true, false]
        const expected = {
            list_sites: READ,
            get_site: READ,
            read_page: READ,
            read_file: READ,
            validate: READ,
            preview: READ,
            list_starters: CATALOG,
            list_themes: CATALOG,
            list_plugins: CATALOG,
            write_page: WRITE,
            write_file: WRITE,
            delete_page: WRITE,
            create_site: [false, false, true],
            add_plugin: [false, false, true],
            publish: [false, true, true],
        }
        const { tools } = await session.client.listTools()
        expect(tools.map((tool) => tool.name).sort()).toEqual(Object.keys(expected).sort())
        for (const tool of tools) {
            const { readOnlyHint, destructiveHint, openWorldHint } = tool.annotations ?? {}
            expect(tool.title, tool.name).toMatch(/\S/)
            // Anthropic's directory reads the title from the annotations only
            expect(tool.annotations.title, tool.name).toBe(tool.title)
            // Anthropic's directory: descriptions state what a tool does, they do not instruct the model
            expect(tool.description, tool.name).not.toMatch(INSTRUCTION)
            expect([readOnlyHint, destructiveHint, openWorldHint], tool.name).toEqual(expected[tool.name])
        }
    })

    it('offers the catalog tools only without a user', async () => {
        const server = createHostedServer({ fetch: async () => new Response('offline', { status: 503 }) })
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
        const client = new Client({ name: 'nera-mcp-test', version: '0.0.0' })
        await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
        const { tools } = await client.listTools()
        expect(tools.map((tool) => tool.name).sort()).toEqual(['list_plugins', 'list_starters', 'list_themes'])
        // no issuer, so no icons in the handshake
        expect(client.getServerVersion()).not.toHaveProperty('icons')
        await client.close()
    })
})

describe('resources and prompts', () => {
    /** A client of a hosted server without a user, serving `docsFile` and the catalogs from `fetch`. */
    async function connectBare(options) {
        const server = createHostedServer(options)
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
        const client = new Client({ name: 'nera-mcp-test', version: '0.0.0' })
        await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
        return client
    }

    it('offers the docs and the three catalogs as resources, and no AGENTS.md', async () => {
        const { resources } = await session.client.listResources()
        expect(resources.map((resource) => resource.uri).sort()).toEqual([
            'nera://catalog/plugins', 'nera://catalog/starters', 'nera://catalog/themes', 'nera://docs/llms-full.txt',
        ])
        const { resourceTemplates } = await session.client.listResourceTemplates()
        expect(resourceTemplates).toEqual([])
    })

    it('serves the docs file and the catalogs through the local functions, also without a user', async () => {
        const dir = tempDir('nera-mcp-hosted-docs-')
        writeFiles(dir, { 'llms-full.txt': '# Nera\n\nAll the docs.\n' })
        const objects = [{ package: { name: '@nera-static/plugin-feed', version: '1.0.0', description: 'Atom feed' } }]
        const fetch = async () => ({ ok: true, status: 200, json: async () => ({ objects }) })
        const client = await connectBare({ docsFile: `${dir}/llms-full.txt`, fetch })
        const docs = await client.readResource({ uri: 'nera://docs/llms-full.txt' })
        expect(docs.contents).toEqual([{ uri: 'nera://docs/llms-full.txt', mimeType: 'text/markdown', text: '# Nera\n\nAll the docs.\n' }])
        const plugins = await client.readResource({ uri: 'nera://catalog/plugins' })
        expect(JSON.parse(plugins.contents[0].text).plugins.map((item) => item.name)).toEqual(['feed'])
        expect(client.getServerCapabilities().prompts).toBeUndefined()
        await client.close()
    })

    it('offers add_page and put_site_online, worded for write_page, validate and publish', async () => {
        for (const name of ['add_page', 'put_site_online']) {
            const { messages } = await session.client.getPrompt({ name, arguments: { site: SITE } })
            const text = messages[0].content.text
            expect(text).toContain('`octo/site`')
            expect(text).toMatch(/nera-draft/)
            expect(text).toMatch(/Call validate[\s\S]*call publish/i)
            expect(text).not.toMatch(/\bbuild\b|create_site|nera:\/\/site/)
        }
        const { messages } = await session.client.getPrompt({ name: 'add_page', arguments: {} })
        expect(messages[0].content.text).toMatch(/write_page[\s\S]*validate[\s\S]*publish/)
        expect(messages[0].content.text).toContain('Call list_sites')
    })

    it('offers the four prompts, each naming only tools and prompts this server has', async () => {
        const { prompts } = await session.client.listPrompts()
        const promptNames = prompts.map((prompt) => prompt.name).sort()
        expect(promptNames).toEqual(['add_page', 'new_blog', 'new_business_website', 'put_site_online'])
        const { tools } = await session.client.listTools()
        const known = new Set([...tools.map((tool) => tool.name), ...promptNames])
        for (const prompt of prompts) {
            const args = Object.fromEntries(prompt.arguments.map((argument) => [argument.name, 'octo/site']))
            for (const given of [{}, args]) {
                const { messages } = await session.client.getPrompt({ name: prompt.name, arguments: given })
                const named = messages[0].content.text.match(/\b[a-z]+(?:_[a-z]+)+\b/g)
                expect(named.filter((word) => !known.has(word))).toEqual([])
            }
        }
    })

    it('words new_business_website and new_blog for create_site, write_page, validate and publish', async () => {
        const { prompts } = await session.client.listPrompts()
        const argumentsOf = (name) => prompts
            .find((prompt) => prompt.name === name).arguments.map((argument) => argument.name)
        expect(argumentsOf('new_business_website')).toEqual(['business', 'name'])
        expect(argumentsOf('new_blog')).toEqual(['topic', 'name'])
        const { tools } = await session.client.listTools()
        const createSiteInputs = Object.keys(tools.find((tool) => tool.name === 'create_site').inputSchema.properties)
        for (const [name, subject, starter] of [['new_business_website', 'business', 'business'], ['new_blog', 'topic', 'blog']]) {
            const { messages } = await session.client.getPrompt({ name, arguments: { [subject]: 'a bakery', name: 'my-bakery' } })
            const text = messages[0].content.text
            expect(text).toContain('a bakery')
            expect(text).toContain('`my-bakery` as `name`')
            expect(text).toContain(`\`${starter}\` starter`)
            const steps = text.slice(text.indexOf('Steps:'))
            const order = ['list_sites', 'list_starters', 'create_site', 'get_site', 'write_page', 'Call validate', 'call publish']
                .map((word) => steps.indexOf(word))
            expect(order).not.toContain(-1)
            expect(order).toEqual([...order].sort((a, b) => a - b))
            expect(text).toMatch(/nera-draft/)
            expect(text).toMatch(/GitHub Pages/)
            // ABOUT_NERA calls a site "a folder of Markdown pages"; what must not appear is a folder to name or pass
            expect(text).not.toMatch(/\bbuild\b|\btheme\b|folder name|\nFolder:|`folder`|Netlify|nera:\/\/site/i)
            // every input the prompt tells the model to pass is one create_site takes
            const passed = [...text.matchAll(/as `([a-z]+)`/g)].map((match) => match[1])
            expect(passed).toEqual(expect.arrayContaining(['name', 'title', 'lang']))
            expect(passed.filter((input) => !createSiteInputs.includes(input))).toEqual([])
            const unnamed = await session.client.getPrompt({ name, arguments: {} })
            expect(unnamed.messages[0].content.text).toMatch(/Ask me for a short lowercase name[\s\S]*create_site/)
        }
        const business = await session.client.getPrompt({ name: 'new_business_website', arguments: {} })
        expect(business.messages[0].content.text).toMatch(/`variants`[\s\S]*`variant`/)
        const blog = await session.client.getPrompt({ name: 'new_blog', arguments: {} })
        expect(blog.messages[0].content.text).not.toMatch(/variant/)
    })

    it('words the catalog tools for the hosted create_site: official starters, no theme, and add_plugin for a signed-in user only', async () => {
        const objects = [
            { package: { name: '@nera-static/theme-blog', version: '2.0.0', description: 'Plain' } },
            { package: { name: '@nera-static/plugin-tags', version: '3.5.0', description: 'Tag pages' } },
        ]
        const fetch = async () => ({ ok: true, status: 200, json: async () => ({ objects }) })
        const client = await connectBare({ fetch })
        const { tools } = await client.listTools()
        const description = (name) => tools.find((tool) => tool.name === name).description
        expect(description('list_starters')).toMatch(/official starters only[\s\S]*`variants`[\s\S]*`variant`/)
        expect(description('list_themes')).toMatch(/a new site gets its look from its starter/)
        expect(description('list_themes')).not.toMatch(/`theme`/)
        expect(description('list_plugins')).toMatch(/are added to a signed-in user's site by their `name`\.$/)
        const themes = await client.callTool({ name: 'list_themes', arguments: {} })
        expect(themes.structuredContent.themes.map((item) => item.name)).toEqual(['blog'])
        expectDataText(themes, 'Found 1 themes: blog. create_site takes no theme here: a new site gets its look from a starter (list_starters).')
        expect(textOf(themes)).not.toMatch(/`theme`/)
        const plugins = await client.callTool({ name: 'list_plugins', arguments: {} })
        expect(textOf(plugins)).toContain('Found 1 plugins: tags. For a signed-in user, add_plugin takes the `name` ' +
            'of an official plugin as `plugin`;')
        await client.close()
        // the signed-in server's registry is unreachable, so the bundled official starters answer
        const starters = await session.call('list_starters')
        expect(textOf(starters))
            .toMatch(/official starter \(`official: true`\) as `starter` to create_site[\s\S]*`variant`/)
    })
})

describe('instructions', () => {
    it('names every site tool (the listings aside) and says where add_plugin comes in the order', async () => {
        const instructions = session.client.getInstructions()
        const { tools } = await session.client.listTools()
        for (const { name } of tools.filter((tool) => !tool.name.startsWith('list_'))) {
            expect(instructions).toContain(name)
        }
        const order = ['Call get_site before editing', 'list_plugins and add it with add_plugin',
            'once a layout includes them', 'After changes call validate'].map((text) => instructions.indexOf(text))
        expect(order).not.toContain(-1)
        expect(order).toEqual([...order].sort((a, b) => a - b))
    })
})

describe('list_sites', () => {
    it('lists the reachable repositories that are Nera sites, across installations', async () => {
        github.addRepo('octo/notes', { 'README.md': '# Notes\n' })
        github.addRepo('octo/app', { 'package.json': '{"dependencies":{"express":"^5.0.0"}}' })
        github.addRepo('team/docs', { 'package.json': SITE_PACKAGE }, { installation: 2, private: true })
        github.addRepo('octo/broken', { 'package.json': '{ not json' })
        const result = await session.call('list_sites')
        expect(result.isError).toBeFalsy()
        expect(result.structuredContent.sites).toEqual([
            { site: 'octo/site', name: 'my-site', nera: '^1.23.0', private: false },
            { site: 'team/docs', name: 'my-site', nera: '^1.23.0', private: true },
        ])
        expect(textOf(result)).toContain('octo/site, team/docs')
        expect(session.tokenRequests).toEqual([USER])
    })

    it('lists the sites of an account that also has a repository named .github', async () => {
        github.addRepo('octo/.github', { 'profile/README.md': '# Octo\n' })
        const result = await session.call('list_sites')
        expect(result.isError).toBeFalsy()
        expect(result.structuredContent.sites.map((site) => site.site)).toEqual(['octo/site'])
    })

    it('says how to grant access when no reachable repository is a Nera site', async () => {
        github.repos.clear()
        github.installations.length = 0
        github.addRepo('octo/notes', { 'README.md': '# Notes\n' })
        const result = await session.call('list_sites')
        expect(result.structuredContent.sites).toEqual([])
        expect(textOf(result)).toMatch(/None of the 1 repositories .* call create_site .* grant the App access/)
    })
})

describe('get_site', () => {
    it('describes the site from main: config, folders, plugins, pages, no draft', async () => {
        const result = await session.call('get_site', { site: SITE })
        expect(result.isError).toBeFalsy()
        expect(result.structuredContent).toEqual({
            site: SITE,
            branch: 'main',
            name: 'my-site',
            nera: '^1.23.0',
            app: { name: 'My site', lang: 'en' },
            appConfigError: null,
            folders: {
                assets: './theme/assets',
                config: './config',
                pages: './pages',
                dist: './public',
                views: './theme/views',
                plugins: './src/plugins',
            },
            theme: null,
            plugins: ['@nera-static/plugin-navigation'],
            pages: ['pages/blog/first.md', 'pages/index.md'],
            draft: { exists: false, ahead: 0 },
        })
        expectDataText(result, 'Site "octo/site" has 2 page(s) and 1 plugin(s). It has no unpublished changes.')
    })

    it('reads from nera-draft while it exists and counts its unpublished commits', async () => {
        const client = createRepoClient({ token: github.token, fetch: github.fetch, apiUrl: API })
        await client.ensureDraft(SITE)
        github.pushFile(SITE, 'nera-draft', 'pages/new.md', '---\nlayout: pages/default.pug\n---\nNew\n')
        github.pushFile(SITE, 'nera-draft', 'pages/other.md', '---\nlayout: pages/default.pug\n---\nOther\n')
        const result = await session.call('get_site', { site: SITE })
        expect(result.structuredContent.branch).toBe('nera-draft')
        expect(result.structuredContent.draft).toEqual({ exists: true, ahead: 2 })
        expect(result.structuredContent.pages).toEqual(['pages/blog/first.md', 'pages/index.md', 'pages/new.md', 'pages/other.md'])
        expectDataText(result, 'Site "octo/site" has 4 page(s) and 1 plugin(s). Its draft (nera-draft) holds 2 unpublished commit(s); publish puts them live.')
    })

    it('follows folders.pages from config/app.yaml and keeps root views without theme/', async () => {
        github.addRepo('octo/custom', {
            'package.json': SITE_PACKAGE,
            'config/app.yaml': 'folders:\n  pages: ./content/\n',
            'content/a.md': '---\nlayout: a.pug\n---\n',
            'pages/not-a-page.md': '---\nlayout: a.pug\n---\n',
            'views/a.pug': 'p a\n',
        })
        const result = await session.call('get_site', { site: 'octo/custom' })
        expect(result.structuredContent.folders).toMatchObject({ pages: './content/', views: './views', assets: './assets' })
        expect(result.structuredContent.pages).toEqual(['content/a.md'])
    })

    it('reports a theme by name and invalid app.yaml without failing', async () => {
        github.addRepo('octo/themed', { 'package.json': SITE_PACKAGE, 'config/app.yaml': 'theme: blog\n' })
        const themed = await session.call('get_site', { site: 'octo/themed' })
        expect(themed.structuredContent.theme).toEqual({ name: 'blog' })
        expect(themed.structuredContent.folders.views).toBe('./theme/views')

        github.addRepo('octo/bad-yaml', { 'package.json': SITE_PACKAGE, 'config/app.yaml': 'name: [unclosed\n' })
        const bad = await session.call('get_site', { site: 'octo/bad-yaml' })
        expect(bad.isError).toBeFalsy()
        expect(bad.structuredContent.app).toEqual({})
        expect(bad.structuredContent.appConfigError).toEqual(expect.any(String))
        expectDataText(bad, 'Site "octo/bad-yaml" has 0 page(s) and 1 plugin(s). It has no unpublished changes. ' +
            `Problem: config/app.yaml is invalid YAML: ${bad.structuredContent.appConfigError}`)
    })

    it('says when GitHub does not list the repository in full', async () => {
        github.intercept = (request) => (request.path.includes('/git/trees/')
            ? Response.json({ tree: [], truncated: true })
            : undefined)
        const result = await session.call('get_site', { site: SITE })
        expect(result.structuredContent.pagesTruncated).toBe(true)
        expectDataText(result, 'Site "octo/site" has 0 page(s) and 1 plugin(s). It has no unpublished changes. ' +
            'The repository is too large for GitHub to list in full, so the page list may be incomplete.')
    })

    it('refuses a pages folder that leaves the repository', async () => {
        github.addRepo('octo/escape', { 'package.json': SITE_PACKAGE, 'config/app.yaml': 'folders:\n  pages: ../elsewhere\n' })
        expectError(await session.call('get_site', { site: 'octo/escape' }), /pages folder \(folders\.pages in config\/app\.yaml\) "\.\.\/elsewhere" contains "\." or "\.\." segments/)
    })

    it('does not list a symbolic link in the pages folder', async () => {
        github.addRepo('octo/links', {
            'package.json': SITE_PACKAGE,
            'pages/index.md': '---\nlayout: a.pug\n---\n',
            'pages/env.md': { symlink: '../.env' },
            '.env': 'TOKEN=secret\n',
        })
        const result = await session.call('get_site', { site: 'octo/links' })
        expect(result.structuredContent.pages).toEqual(['pages/index.md'])
    })
})

describe('the site check (D3)', () => {
    it('refuses a repository outside the user\'s installations, without reading it', async () => {
        github.addRepo('evil/site', { 'package.json': SITE_PACKAGE })
        const installation = github.installations.find((entry) => entry.repos.includes('evil/site'))
        installation.repos.splice(installation.repos.indexOf('evil/site'), 1)
        github.requests.length = 0
        for (const name of ['get_site', 'read_file']) {
            expectError(await session.call(name, { site: 'evil/site', path: 'package.json' }), /not one the Nera Static GitHub App can reach for you\. Call list_sites/)
        }
        expect(github.requests.some((request) => request.path.startsWith('/repos/evil/'))).toBe(false)
    })

    it('refuses a reachable repository that is no Nera site', async () => {
        github.addRepo('octo/app', { 'package.json': '{"dependencies":{"express":"^5.0.0"}}', 'secret.txt': 'x' })
        expectError(await session.call('read_file', { site: 'octo/app', path: 'secret.txt' }), /"octo\/app" is not a Nera site: its package\.json on main does not depend on @nera-static\/nera/)
        github.addRepo('octo/empty', {})
        expectError(await session.call('get_site', { site: 'octo/empty' }), /not a Nera site/)
    })

    it('refuses a malformed site name before any request', async () => {
        github.requests.length = 0
        for (const site of ['site', 'octo/site/extra', '../octo', 'octo/..']) {
            expectError(await session.call('get_site', { site }), /is not a GitHub repository name/)
        }
        expect(github.requests).toEqual([])
    })

    it('matches the repository name case-insensitively and answers with its own spelling', async () => {
        const result = await session.call('get_site', { site: 'Octo/Site' })
        expect(result.structuredContent.site).toBe(SITE)
    })
})

describe('read_page', () => {
    it('returns the frontmatter as JSON and the body', async () => {
        const result = await session.call('read_page', { site: SITE, path: 'pages/index.md' })
        expect(result.structuredContent).toEqual({
            site: SITE,
            branch: 'main',
            path: 'pages/index.md',
            frontmatter: { layout: 'pages/default.pug', title: 'Home' },
            body: '# Welcome\n',
        })
        expectDataText(result, 'Read pages/index.md (layout: pages/default.pug).')
    })

    it('reads the draft version of a page while the draft exists', async () => {
        const client = createRepoClient({ token: github.token, fetch: github.fetch, apiUrl: API })
        await client.ensureDraft(SITE)
        github.pushFile(SITE, 'nera-draft', 'pages/index.md', '---\nlayout: pages/default.pug\ntitle: Draft\n---\nDraft\n')
        const result = await session.call('read_page', { site: SITE, path: 'pages/index.md' })
        expect(result.structuredContent).toMatchObject({ branch: 'nera-draft', frontmatter: { title: 'Draft' }, body: 'Draft\n' })
    })

    it('reports invalid frontmatter instead of failing', async () => {
        github.pushFile(SITE, 'main', 'pages/bad.md', '---\ntitle: [unclosed\n---\nBody\n')
        const result = await session.call('read_page', { site: SITE, path: 'pages/bad.md' })
        expect(result.isError).toBeFalsy()
        expect(result.structuredContent.frontmatter).toBeNull()
        expect(result.structuredContent.frontmatterError).toEqual(expect.any(String))
        const { frontmatterError } = result.structuredContent
        expectDataText(result, `Read pages/bad.md, but its frontmatter is invalid YAML: ${frontmatterError} ` +
            'Fix it with write_page, passing the whole frontmatter.')
    })

    it('refuses a missing page, a path outside the pages folder and a non-Markdown file', async () => {
        expectError(await session.call('read_page', { site: SITE, path: 'pages/nope.md' }), /The page "pages\/nope\.md" does not exist on main of octo\/site\. Call get_site/)
        expectError(await session.call('read_page', { site: SITE, path: 'config/app.yaml' }), /not inside the site's pages folder \(pages\/\)/)
        expectError(await session.call('read_page', { site: SITE, path: 'pages' }), /not inside the site's pages folder/)
        expectError(await session.call('read_page', { site: SITE, path: 'pages/blog' }), /does not end in \.md/)
    })

    it('refuses a symbolic link, even one that points at a page', async () => {
        github.addRepo('octo/links', {
            'package.json': SITE_PACKAGE,
            'pages/index.md': '---\nlayout: a.pug\n---\n',
            'pages/alias.md': { symlink: 'index.md' },
            'pages/env.md': { symlink: '../.env' },
            '.env': 'TOKEN=secret\n',
        })
        for (const page of ['pages/alias.md', 'pages/env.md']) {
            const result = await session.call('read_page', { site: 'octo/links', path: page })
            expectError(result, /is a symbolic link in octo\/links; these tools do not follow links/)
            expect(textOf(result)).not.toContain('secret')
        }
    })
})

describe('read_file', () => {
    it('returns a text file\'s content', async () => {
        const result = await session.call('read_file', { site: SITE, path: 'config/app.yaml' })
        expect(result.structuredContent).toEqual({ site: SITE, branch: 'main', path: 'config/app.yaml', content: 'name: My site\nlang: en\n' })
        expect(textOf(result)).toBe('name: My site\nlang: en\n')
    })

    it('refuses a missing file, a folder, a binary file and a file over 1 MB', async () => {
        github.pushFile(SITE, 'main', 'assets/big.css', 'a'.repeat(1024 * 1024 + 1))
        github.requests.length = 0
        expectError(await session.call('read_file', { site: SITE, path: 'nope.txt' }), /The file "nope\.txt" does not exist on main of octo\/site/)
        expectError(await session.call('read_file', { site: SITE, path: 'pages' }), /"pages" is a folder, not a file/)
        expectError(await session.call('read_file', { site: SITE, path: 'assets/logo.png' }), /is a binary file/)
        expectError(await session.call('read_file', { site: SITE, path: 'assets/big.css' }), /is 1048577 bytes, more than the 1048576 bytes read_file returns/)
        // the large file's content is never downloaded
        expect(github.requests.some((request) => request.path.includes('/git/blobs/'))).toBe(false)
    })

    it('refuses git internals and files that can hold secrets, before any request', async () => {
        github.requests.length = 0
        for (const file of ['.git/config', '.env', '.env.production', 'config/.npmrc']) {
            expectError(await session.call('read_file', { site: SITE, path: file }), /never read or change/)
        }
        expect(github.requests).toEqual([])
    })

    it('refuses paths that leave the repository, before any request', async () => {
        github.requests.length = 0
        const cases = [
            ['../other/package.json', /contains "\." or "\.\." segments/],
            ['pages/../../x', /contains "\." or "\.\." segments/],
            ['/etc/passwd', /is absolute/],
            ['pages\\index.md', /contains a backslash/],
            ['pages//index.md', /empty segment/],
            ['', /is empty/],
        ]
        for (const [file, pattern] of cases) {
            expectError(await session.call('read_file', { site: SITE, path: file }), pattern)
            expectError(await session.call('read_page', { site: SITE, path: file }), pattern)
        }
        expect(github.requests).toEqual([])
    })

    it('refuses a symbolic link to a secret file and never returns its content', async () => {
        github.addRepo('octo/links', { 'package.json': SITE_PACKAGE, 'notes.txt': { symlink: '.env' }, '.env': 'TOKEN=secret\n' })
        const result = await session.call('read_file', { site: 'octo/links', path: 'notes.txt' })
        expectError(result, /"notes\.txt" is a symbolic link/)
        expect(JSON.stringify(result)).not.toContain('secret')
    })
})

describe('the sign-in and GitHub failures', () => {
    it('turns a lost sign-in into a tool error that says how to reconnect', async () => {
        await session.close()
        session = await connect({ githubToken: async () => { throw new SignInRequiredError('The GitHub sign-in has expired. Sign in again: remove the Nera connector in your AI assistant and connect it once more.') } })
        for (const [name, args] of [['list_sites', {}], ['get_site', { site: SITE }], ['read_file', { site: SITE, path: 'config/app.yaml' }]]) {
            const result = await session.call(name, args)
            expectError(result, /sign-in has expired\. Sign in again: remove the Nera connector/)
        }
    })

    it('turns a GitHub refusal into a tool error without the token', async () => {
        github.intercept = () => Response.json({ message: `Server Error for ${github.token}` }, { status: 500 })
        const result = await session.call('list_sites')
        expectError(result, /GitHub refused GET \/user\/installations: Server Error for \[token\]/)
        expect(JSON.stringify(result)).not.toContain(github.token)
    })

    it('adds how to reconnect when GitHub no longer accepts the token', async () => {
        await session.close()
        session = await connect({ githubToken: async () => 'ghu_revoked' })
        expectError(await session.call('list_sites'), /Bad credentials Sign in again: remove the Nera connector/)
    })

    it('never puts the token into a result', async () => {
        const results = [
            await session.call('list_sites'),
            await session.call('get_site', { site: SITE }),
            await session.call('read_page', { site: SITE, path: 'pages/index.md' }),
            await session.call('read_file', { site: SITE, path: 'config/app.yaml' }),
        ]
        for (const result of results) expect(JSON.stringify(result)).not.toContain(github.token)
    })
})

describe('the folder helpers', () => {
    it('turns a configured folder into a repository path', () => {
        expect(repoFolder('./pages', 'pages')).toBe('pages')
        expect(repoFolder('content/', 'pages')).toBe('content')
        expect(repoFolder('./a/b/../c', 'pages')).toBe('a/c')
        expect(() => repoFolder('/abs', 'pages')).toThrow(/is absolute/)
        expect(() => repoFolder('.', 'pages')).toThrow(/"\." or "\.\." segments/)
    })

    it('probes theme/ and views/ in the tree, not on the server, and leaves no folder behind', () => {
        const before = fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('nera-mcp-folders-'))
        expect(treeFolders({}, [{ path: 'theme', type: 'tree', mode: '040000' }]).views).toBe('./theme/views')
        expect(treeFolders({}, []).views).toBe('./views')
        expect(treeFolders({}, [{ path: 'theme', type: 'blob', mode: '120000' }]).views).toBe('./views')
        expect(treeFolders({ theme: 'blog' }, [{ path: 'views', type: 'tree', mode: '040000' }]).views).toBe('./views')
        expect(fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('nera-mcp-folders-'))).toEqual(before)
    })
})
