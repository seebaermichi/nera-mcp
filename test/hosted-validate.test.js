import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { tempDir, writeFiles } from '@nera-static/test-utils'
import { validateSite } from '@nera-static/validate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NPM_REGISTRY, checkoutEnv, createCheckouts } from '../src/hosted/checkout.js'
import { createRepoClient } from '../src/hosted/repo.js'
import { registerHostedValidateTool } from '../src/hosted/tools/validate.js'
import { createRunner } from '../src/runner.js'
import { API, connectHosted, fakeGitHub } from './helpers/fake-github.js'
import { expectDataText, expectError, SITE_PACKAGE, textOf } from './helpers.js'

const SITE = 'octo/site'
const SECRET = 'SERVER-SECRET-4711'
const THEME = '@nera-static/theme-blog'
/** The validator's rule for a path that leaves its `root`, here the checkout. */
const OUTSIDE_ROOT = 'path-outside-root'

/** A Nera site with one valid page and one whose layout is missing. */
const SITE_FILES = {
    'package.json': SITE_PACKAGE,
    'config/app.yaml': 'name: My site\nlang: en\n',
    'pages/index.md': '---\nlayout: pages/default.pug\ntitle: Home\n---\n# Welcome\n',
    'pages/broken.md': '---\nlayout: pages/missing.pug\ntitle: Broken\n---\nHello\n',
    'theme/views/pages/default.pug': 'p= meta.title\n',
}

/** The theme package's files: what `pages/default.pug` of SITE_FILES needs. */
const THEME_FILES = {
    'package.json': JSON.stringify({ name: THEME, version: '1.0.0' }),
    'views/pages/default.pug': 'p= meta.title\n',
}

let tmp
let checkoutsDir
let outside
let github
let registry
let session
let calls

beforeEach(async () => {
    tmp = tempDir('nera-mcp-validate-')
    checkoutsDir = path.join(tmp, 'checkouts')
    outside = path.join(tmp, 'outside')
    await fs.mkdir(checkoutsDir)
    // a file of "the server" that no validate result may show
    writeFiles(outside, {
        'secret.yaml': `key: [${SECRET}\n`,
        'secret.md': `---\nlayout: [${SECRET}\n---\n`,
        'theme/views/pages/default.pug': 'p= meta.title\n',
    })
    calls = []
    github = fakeGitHub()
    github.addRepo(SITE, SITE_FILES)
    registry = fakeRegistry()
    await useTarball(SITE_FILES)
    session = await connectHosted(github, { checkouts: checkouts() })
})

afterEach(async () => {
    vi.unstubAllEnvs()
    await session.close()
})

/** Checkouts in `checkoutsDir` whose runner records every call and runs the real tar, and whose fetch is the fake registry. */
function checkouts(options = {}) {
    const real = createRunner()
    const runner = async (command, args, runOptions) => {
        calls.push({ command, args, cwd: runOptions.cwd, env: runOptions.env })
        if (command === 'tar') return real(command, args, runOptions)
        throw new Error(`${command} is not expected`)
    }
    return createCheckouts({ runner, fetch: registry.fetch, tmpdir: checkoutsDir, ...options })
}

/**
 * Packs `files` (plus symbolic links, path → target) into a gzipped tarball
 * with one top folder: `owner-name-sha/` as GitHub packs a repository,
 * `package/` as npm packs a package. Returns the folder it was packed from.
 */
async function pack(files, links = {}, topName = 'octo-site-abc1234') {
    const parent = await fs.mkdtemp(path.join(tmp, 'pack-'))
    const top = path.join(parent, topName)
    writeFiles(top, files)
    for (const [link, target] of Object.entries(links)) {
        await fs.mkdir(path.dirname(path.join(top, link)), { recursive: true })
        await fs.symlink(target, path.join(top, link))
    }
    const archive = path.join(parent, 'archive.tgz')
    execFileSync('tar', ['-czf', archive, '-C', parent, topName])
    return { top, tarball: await fs.readFile(archive) }
}

/** Packs `files` and makes it the tarball the fake GitHub serves. */
async function useTarball(files, links) {
    const packed = await pack(files, links)
    github.repos.get(SITE).tarball = packed.tarball
    return packed.top
}

/**
 * A fake npm registry: `publish` adds a version of a package (its abbreviated
 * metadata and its tarball), `fetch` serves them and answers 404 otherwise,
 * `requests` records every call.
 */
function fakeRegistry() {
    const packuments = new Map()
    const tarballs = new Map()
    const requests = []
    return {
        requests,
        packuments,
        async publish(name, version, files = THEME_FILES, links = {}) {
            const tarballUrl = `${NPM_REGISTRY}${name}/-/${name.split('/').pop()}-${version}.tgz`
            tarballs.set(tarballUrl, (await pack(files, links, 'package')).tarball)
            const packument = packuments.get(name) ?? { name, 'dist-tags': {}, versions: {} }
            packument.versions[version] = { name, version, dist: { tarball: tarballUrl } }
            if (!version.includes('-')) packument['dist-tags'].latest = version
            packuments.set(name, packument)
            return tarballUrl
        },
        async fetch(url, options) {
            requests.push({ url, options })
            const name = decodeURIComponent(url.slice(NPM_REGISTRY.length))
            if (url.startsWith(NPM_REGISTRY) && packuments.has(name)) return Response.json(packuments.get(name))
            if (tarballs.has(url)) return new Response(tarballs.get(url))
            return new Response('not found', { status: 404 })
        },
    }
}

/** A site that uses THEME: no views of its own, `theme: blog`, and `package` as its package.json. */
function themedSite(pkg = { name: 'my-site', dependencies: { [THEME]: '^1.0.0' } }, extra = {}) {
    const files = { ...SITE_FILES, 'config/app.yaml': 'name: My site\ntheme: blog\n', 'package.json': JSON.stringify(pkg), ...extra }
    delete files['theme/views/pages/default.pug']
    return files
}

/** A v3 lockfile that pins THEME to `version`, from `resolved`. */
function lockfile(version, resolved = `${NPM_REGISTRY}${THEME}/-/theme-blog-${version}.tgz`) {
    return JSON.stringify({ lockfileVersion: 3, packages: { '': { name: 'my-site' }, [`node_modules/${THEME}`]: { version, resolved } } })
}

/** Expects no checkout to be left behind. */
async function expectNoCheckout() {
    expect(await fs.readdir(checkoutsDir)).toEqual([])
}

const requestedUrls = () => registry.requests.map((request) => request.url)

/**
 * Validates SITE and returns its `path-outside-root` records, after checking
 * what holds for every escape: the result is a normal one with `ok: false`,
 * and it shows nothing of the server, neither the content of a file outside
 * the checkout nor where the checkout is.
 */
async function outsideRecords() {
    const result = await session.call('validate', { site: SITE })
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent.ok).toBe(false)
    const shown = JSON.stringify(result)
    expect(shown).not.toContain(SECRET)
    expect(shown).not.toContain(checkoutsDir)
    return result.structuredContent.results.filter((record) => record.rule === OUTSIDE_ROOT)
}

/** The one `path-outside-root` record of the theme `spec`: it quotes the spec as written, at the `theme:` line, or at none for NERA_THEME. */
function themeRecord(spec, line = null) {
    return expect.objectContaining({
        file: 'config/app.yaml',
        line,
        severity: 'error',
        message: expect.stringContaining(`theme: "${spec}" names no theme package`),
    })
}

/** Installs a working theme package `name` in a node_modules folder above every checkout, as if it were the server's own. */
function installAboveCheckout(name) {
    writeFiles(path.join(tmp, 'node_modules', name), {
        'package.json': JSON.stringify({ name }),
        'views/pages/default.pug': 'p= meta.title\n',
    })
}

describe('validate', () => {
    it('returns the records of a local validate of the same site unchanged, with counts', async () => {
        const top = await useTarball(SITE_FILES)
        const local = validateSite({ cwd: top, root: top })
        expect(local.some((record) => record.severity === 'error')).toBe(true)

        const result = await session.call('validate', { site: SITE })
        expect(result.isError).toBeFalsy()
        expect(result.structuredContent).toEqual({
            site: SITE,
            branch: 'main',
            ok: false,
            counts: { errors: local.filter((r) => r.severity === 'error').length, warnings: local.filter((r) => r.severity !== 'error').length },
            results: local,
        })
        expectDataText(result, '"octo/site" (main) has 1 error(s) and 0 warning(s); each message says how to fix it.')
        // a site without a theme package downloads nothing from the registry
        expect(registry.requests).toEqual([])
        await expectNoCheckout()
    })

    it('calls the validator with the checkout\'s site folder as both cwd and root, trusting no theme package outside it', async () => {
        const received = []
        const server = new McpServer({ name: 'nera-mcp-test-server', version: '0.0.0' })
        registerHostedValidateTool(server, {
            repos: async () => createRepoClient({ token: github.token, fetch: github.fetch, apiUrl: API }),
            userId: 'user-1',
            checkouts: checkouts(),
            validate: (options) => {
                received.push(options)
                return []
            },
        })
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
        const client = new Client({ name: 'nera-mcp-test', version: '0.0.0' })
        await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
        try {
            const result = await client.callTool({ name: 'validate', arguments: { site: SITE } })
            expect(result.isError).toBeFalsy()
            expect(result.structuredContent).toMatchObject({ ok: true, results: [] })
        } finally {
            await client.close()
            await server.close()
        }

        expect(received).toHaveLength(1)
        const [{ cwd, root, ...others }] = received
        expect(others).toEqual({ trustPackageTheme: false })
        expect(root).toBe(cwd)
        // <checkoutsDir>/nera-mcp-checkout-<random>/site
        expect(path.basename(cwd)).toBe('site')
        expect(path.dirname(path.dirname(cwd))).toBe(checkoutsDir)
        await expectNoCheckout()
    })

    it('checks the draft when there is one', async () => {
        const repo = github.repos.get(SITE)
        repo.refs.set('nera-draft', repo.refs.get('main'))
        const draft = github.pushFile(SITE, 'nera-draft', 'pages/new.md', '---\nlayout: pages/default.pug\n---\n')
        const result = await session.call('validate', { site: SITE })
        expect(result.structuredContent.branch).toBe('nera-draft')
        expect(github.requests.some((request) => request.path === `/repos/${SITE}/tarball/${draft}`)).toBe(true)
    })

    it('says a valid draft is ready to publish', async () => {
        const valid = { ...SITE_FILES }
        delete valid['pages/broken.md']
        await useTarball(valid)
        const repo = github.repos.get(SITE)
        repo.refs.set('nera-draft', repo.refs.get('main'))
        const result = await session.call('validate', { site: SITE })
        expect(result.structuredContent).toMatchObject({ ok: true, counts: { errors: 0, warnings: 0 }, results: [] })
        expect(textOf(result)).toBe('"octo/site" (nera-draft) is valid. Call publish to put the draft live.')
    })

    it('downloads the theme version the lockfile pins and validates like a local validate with that theme installed', async () => {
        const pinned = await registry.publish(THEME, '1.0.0')
        await registry.publish(THEME, '1.2.0', { ...THEME_FILES, 'views/pages/default.pug': 'p version 1.2.0\n' })
        const files = themedSite(undefined, { 'package-lock.json': lockfile('1.0.0') })
        const top = await useTarball(files)
        writeFiles(path.join(top, 'node_modules', THEME), THEME_FILES)
        const local = validateSite({ cwd: top, root: top })
        // pages/index.md finds its layout in the theme; only pages/broken.md is reported
        expect(local.map((record) => record.file)).toEqual(['pages/broken.md'])

        const result = await session.call('validate', { site: SITE })
        expect(result.structuredContent.results).toEqual(local)
        expect(requestedUrls()).toEqual([`${NPM_REGISTRY}@nera-static%2ftheme-blog`, pinned])
        await expectNoCheckout()
    })

    it('without a lockfile, downloads the highest version in package.json\'s range, or the version of its tag', async () => {
        await registry.publish(THEME, '1.0.0')
        const highest = await registry.publish(THEME, '1.4.0')
        const next = await registry.publish(THEME, '2.0.0-beta.1')
        await registry.publish(THEME, '2.1.0')
        registry.packuments.get(THEME)['dist-tags'].next = '2.0.0-beta.1'

        await useTarball(themedSite())
        expect((await session.call('validate', { site: SITE })).structuredContent.results).not.toContainEqual(expect.objectContaining({ file: 'pages/index.md' }))
        expect(requestedUrls().at(-1)).toBe(highest)

        await useTarball(themedSite({ name: 'my-site', devDependencies: { [THEME]: 'next' } }))
        expect((await session.call('validate', { site: SITE })).isError).toBeFalsy()
        expect(requestedUrls().at(-1)).toBe(next)
    })

    it('downloads nothing for a theme the site does not depend on, and the validator reports it', async () => {
        await registry.publish(THEME, '1.0.0')
        await useTarball(themedSite({ name: 'my-site' }))
        expect(await outsideRecords()).toEqual([themeRecord('blog', 2)])
        expect(registry.requests).toEqual([])
        await expectNoCheckout()
    })

    it('refuses a theme the site names outside the npm registry, before downloading anything', async () => {
        await registry.publish(THEME, '1.0.0')
        for (const [files, pattern] of [
            [themedSite(undefined, { 'package-lock.json': lockfile('1.0.0', 'git+ssh://git@github.com/acme/theme.git#abc') }), /The theme @nera-static\/theme-blog in package-lock\.json comes from "git\+ssh:.*", not from the npm registry/],
            [themedSite(undefined, { 'package-lock.json': lockfile('1.0.0', 'https://registry.npmjs.org.evil.example/theme.tgz') }), /comes from "https:\/\/registry\.npmjs\.org\.evil\.example/],
            [themedSite(undefined, { 'npm-shrinkwrap.json': lockfile('1.0.0', 'file:../outside/theme.tgz') }), /in npm-shrinkwrap\.json comes from "file:/],
            [themedSite(undefined, { 'package-lock.json': lockfile('git+ssh://git@github.com/acme/theme.git') }), /has the version "git\+ssh:.*", which is none/],
            [themedSite(undefined, { 'package-lock.json': '{ not json' }), /package-lock\.json is not valid JSON/],
            ...['git+ssh://git@github.com/acme/theme.git', 'github:acme/theme', 'https://evil.example/theme.tgz', 'file:../outside', 'npm:other@^1.0.0'].map((spec) => [
                themedSite({ name: 'my-site', dependencies: { [THEME]: spec } }),
                new RegExp(
                    'The theme @nera-static\\/theme-blog in package\\.json \\(dependencies\\) is ".*", which is ' +
                    'not a version range or tag of the npm registry',
                ),
            ]),
        ]) {
            await useTarball(files)
            expectError(await session.call('validate', { site: SITE }), pattern)
        }
        expect(registry.requests).toEqual([])
        await expectNoCheckout()
    })

    it('fetches only the theme\'s entry and tarball, from the registry alone, never following a redirect', async () => {
        await registry.publish(THEME, '1.0.0')
        registry.packuments.get(THEME).versions['1.0.0'].dist.tarball = 'http://169.254.169.254/latest/meta-data/'
        await useTarball(themedSite())
        expectError(await session.call('validate', { site: SITE }), /names no download of @nera-static\/theme-blog@1\.0\.0 on https:\/\/registry\.npmjs\.org\//)
        expect(requestedUrls()).toEqual([`${NPM_REGISTRY}@nera-static%2ftheme-blog`])
        for (const request of registry.requests) expect(request.options.redirect).toBe('error')
        await expectNoCheckout()
    })

    it('reports a theme package or version the registry does not have', async () => {
        await useTarball(themedSite())
        expectError(await session.call('validate', { site: SITE }), /The theme package @nera-static\/theme-blog is not on the npm registry/)
        await registry.publish(THEME, '1.0.0')
        await useTarball(themedSite(undefined, { 'package-lock.json': lockfile('1.9.9') }))
        expectError(await session.call('validate', { site: SITE }), /has no version "1\.9\.9" on the npm registry/)
        await useTarball(themedSite({ name: 'my-site', dependencies: { [THEME]: '^3.0.0' } }))
        expectError(await session.call('validate', { site: SITE }), /has no version "\^3\.0\.0"/)
        await expectNoCheckout()
    })

    it('runs no npm and gives tar nothing of this process\'s env but PATH', async () => {
        vi.stubEnv('NERA_MCP_TOKEN_KEY', 'never-pass-this')
        await registry.publish(THEME, '1.0.0')
        await useTarball(themedSite())
        expect((await session.call('validate', { site: SITE })).isError).toBeFalsy()
        expect(calls.map((call) => call.command)).toEqual(['tar', 'tar'])
        for (const call of calls) {
            expect(call.env).toEqual(checkoutEnv())
            expect(Object.keys(call.env).sort()).toEqual(['NO_COLOR', 'PATH', 'npm_config_logs_dir', 'npm_config_logs_max'])
            expect(call.cwd.startsWith(checkoutsDir)).toBe(true)
        }
        await expectNoCheckout()
    })

    it('deletes every symbolic link of the repository before the validator reads the checkout', async () => {
        const files = { ...SITE_FILES }
        delete files['config/app.yaml']
        await useTarball(files, {
            'config/app.yaml': path.join(outside, 'secret.yaml'),
            'pages/leak.md': path.join(outside, 'secret.md'),
            'theme/views/pages/leak.pug': '../../../../outside/secret.yaml',
        })
        const result = await session.call('validate', { site: SITE })
        expect(result.isError).toBeFalsy()
        expect(JSON.stringify(result)).not.toContain(SECRET)
        expect(result.structuredContent.results.map((r) => r.file)).not.toContain('pages/leak.md')
        await expectNoCheckout()
    })

    it('deletes the symbolic links of the theme package before validating', async () => {
        await registry.publish(THEME, '1.0.0', { 'package.json': THEME_FILES['package.json'] }, { views: path.join(outside, 'theme/views') })
        await useTarball(themedSite())
        const result = await session.call('validate', { site: SITE })
        expect(result.structuredContent.results).toContainEqual(expect.objectContaining({ rule: 'theme-unresolved' }))
        await expectNoCheckout()
    })

    it('reports folders and a local theme in config/app.yaml that point outside the repository', async () => {
        // three levels up from the checkout's site folder is the test's folder, where outside/ is
        for (const [config, line, existing, missing] of [
            ['folders:\n  pages: <path>\n', 2, '../../../outside', '../../../nothing'],
            ['folders:\n  views: <path>\n', 2, outside, path.join(tmp, 'nothing')],
            ['name: My site\ntheme: <path>\n', 2, '../../../outside/theme', '../../../outside/nothing'],
        ]) {
            const messages = []
            for (const target of [existing, missing]) {
                await useTarball({ ...SITE_FILES, 'config/app.yaml': config.replace('<path>', target) })
                const records = await outsideRecords()
                expect(records).toHaveLength(1)
                expect(records[0]).toMatchObject({ file: 'config/app.yaml', line, severity: 'error' })
                expect(records[0].message).toContain(target)
                messages.push(records[0].message.replace(target, '<path>'))
            }
            // the same text for an existing and a missing target: no existence oracle
            expect(messages[0]).toBe(messages[1])
        }
        expect(registry.requests).toEqual([])
        await expectNoCheckout()
    })

    it('reports a theme that is neither a package name nor a local folder, and requests nothing for it', async () => {
        for (const theme of ['@acme/../../../outside', `${outside}/theme`, '@acme/theme/../../../../outside', 'acme/theme']) {
            // a dependency of that name, so only the name check keeps it from the registry
            await useTarball({
                ...SITE_FILES,
                'config/app.yaml': `name: My site\ntheme: "${theme}"\n`,
                'package.json': JSON.stringify({ name: 'my-site', dependencies: { [theme]: '^1.0.0' } }),
            })
            expect(await outsideRecords()).toEqual([themeRecord(theme, 2)])
        }
        expect(registry.requests).toEqual([])
        await expectNoCheckout()
    })

    it('reports a layout that leaves the repository, whether its target exists or not', async () => {
        const messages = []
        // five levels up from theme/views is the test's folder, where outside/ is
        for (const layout of ['../../../../../outside/theme/views/pages/default.pug', '../../../../../outside/nothing.pug', `../../../../../../../..${outside}/secret.yaml`]) {
            await useTarball({ ...SITE_FILES, 'pages/leak.md': `---\nlayout: ${layout}\n---\n` })
            const records = await outsideRecords()
            expect(records).toHaveLength(1)
            expect(records[0]).toMatchObject({ file: 'pages/leak.md', line: 2, severity: 'error' })
            expect(records[0].message).toContain(layout)
            messages.push(records[0].message.replace(layout, '<layout>'))
        }
        // the same text for an existing and a missing target: no existence oracle
        expect(messages[0]).toBe(messages[1])
        expect(messages[0]).toBe(messages[2])
        await expectNoCheckout()
    })

    it('reports a layout wherever the validator reads one: a fence left open, merge keys, but no dot folder', async () => {
        const escape = '../../../../../outside/nothing.pug'
        for (const page of [
            // no closing `---`: the rest of the file is the frontmatter
            `---\nlayout: ${escape}\n`,
            // a `<<` merge key, which the build and the validator resolve
            `---\nbase: &base\n  layout: ${escape}\n<<: *base\n---\n`,
        ]) {
            await useTarball({ ...SITE_FILES, 'pages/leak.md': page })
            const records = await outsideRecords()
            expect(records).toHaveLength(1)
            expect(records[0].file).toBe('pages/leak.md')
            expect(records[0].message).toContain(escape)
        }

        // a dot folder the validator skips, as the build does
        await useTarball({ ...SITE_FILES, 'pages/.drafts/leak.md': `---\nlayout: ${escape}\n---\n` })
        const drafts = await session.call('validate', { site: SITE })
        expect(drafts.isError).toBeFalsy()
        expect(JSON.stringify(drafts)).not.toContain('.drafts')
        expect(drafts.structuredContent.results).not.toContainEqual(expect.objectContaining({ rule: OUTSIDE_ROOT }))
        await expectNoCheckout()
    })

    it('counts a folder named ..foo as inside the repository, a sibling site..foo as outside', async () => {
        // theme/views/../../..foo is the checkout's own ..foo folder
        await useTarball({
            ...SITE_FILES,
            'config/app.yaml': 'name: My site\nfolders:\n  pages: ./..pages\n',
            '..pages/index.md': '---\nlayout: ../../..foo/default.pug\n---\n',
            '..foo/default.pug': 'p= meta.title\n',
        })
        const inside = await session.call('validate', { site: SITE })
        expect(inside.isError).toBeFalsy()
        expect(inside.structuredContent).toMatchObject({ ok: true, results: [] })

        // three levels up from theme/views is the checkout's parent, beside the site folder
        await useTarball({ ...SITE_FILES, 'pages/leak.md': '---\nlayout: ../../../site..foo/default.pug\n---\n' })
        expect(await outsideRecords()).toEqual([expect.objectContaining({ file: 'pages/leak.md', line: 2 })])
        await expectNoCheckout()
    })

    it('reports a Pug include or extends that leaves the repository, in the site\'s views and in the theme package', async () => {
        writeFiles(outside, { 'server.pug': `include ${SECRET}\n` })
        // six levels up from theme/views/pages is the test's folder
        const messages = []
        for (const target of ['../../../../../../outside/server.pug', '../../../../../../outside/nothing.pug']) {
            await useTarball({ ...SITE_FILES, 'theme/views/pages/default.pug': `include ${target}\n` })
            const records = await outsideRecords()
            expect(records).toEqual([expect.objectContaining({ file: 'theme/views/pages/default.pug', line: 1, severity: 'error' })])
            expect(records[0].message).toContain(target)
            messages.push(records[0].message.replace(target, '<target>'))
        }
        // the same text for an existing and a missing target: no existence oracle
        expect(messages[0]).toBe(messages[1])

        // reached through an extends, with a filter and a leading slash
        await useTarball({ ...SITE_FILES, 'theme/views/pages/default.pug': 'extends ../layout\n', 'theme/views/layout.pug': 'p x\n  include:markdown-it /../../../../outside/server\n' })
        expect(await outsideRecords()).toEqual([expect.objectContaining({ file: 'theme/views/layout.pug', line: 2 })])

        // an absolute target starts at the site's views, as in Pug: no escape
        await useTarball({ ...SITE_FILES, 'theme/views/pages/default.pug': `include ${outside}/server.pug\n` })
        const absolute = await session.call('validate', { site: SITE })
        expect(absolute.isError).toBeFalsy()
        expect(absolute.structuredContent.results).toContainEqual(expect.objectContaining({ rule: 'include-unresolved', file: 'theme/views/pages/default.pug' }))
        expect(absolute.structuredContent.results).not.toContainEqual(expect.objectContaining({ rule: OUTSIDE_ROOT }))
        expect(JSON.stringify(absolute)).not.toContain(SECRET)

        // the downloaded theme package, whose template reaches out
        // (nine levels up from node_modules/@nera-static/theme-blog/views/pages)
        await registry.publish(THEME, '1.0.0', { ...THEME_FILES, 'views/pages/default.pug': 'include ../../../../../../../../../outside/server.pug\n' })
        await useTarball(themedSite())
        expect(await outsideRecords()).toEqual([
            expect.objectContaining({ file: 'node_modules/@nera-static/theme-blog/views/pages/default.pug', line: 1 }),
        ])
        await expectNoCheckout()
    })

    it('reports a theme found in a node_modules folder above the checkout', async () => {
        installAboveCheckout('@acme/theme')
        await useTarball({ ...SITE_FILES, 'config/app.yaml': 'name: My site\ntheme: "@acme/theme"\n' })
        expect(await outsideRecords()).toEqual([themeRecord('@acme/theme', 2)])
        // the rest of the report comes with it
        const { results } = (await session.call('validate', { site: SITE })).structuredContent
        expect(results).toContainEqual(expect.objectContaining({ rule: 'layout-unresolved', file: 'pages/broken.md' }))
        expect(registry.requests).toEqual([])
        await expectNoCheckout()
    })

    it('reports a theme above the checkout that only the server\'s NERA_THEME names, without a line', async () => {
        installAboveCheckout('@acme/theme')
        // core reads NERA_THEME before `theme:`, so the site's app.yaml names no theme at all
        vi.stubEnv('NERA_THEME', '@acme/theme')
        expect(await outsideRecords()).toEqual([themeRecord('@acme/theme')])
        expect(registry.requests).toEqual([])
        await expectNoCheckout()
    })

    it('leaves no checkout behind when the registry cannot be reached, and prints nothing to stdout', async () => {
        const stdoutWrite = vi.spyOn(process.stdout, 'write')
        await session.close()
        session = await connectHosted(github, { checkouts: checkouts({ fetch: async () => { throw new Error('getaddrinfo ENOTFOUND registry.npmjs.org') } }) })
        await useTarball(themedSite())
        expectError(await session.call('validate', { site: SITE }), /Downloading the registry entry of @nera-static\/theme-blog from the npm registry failed \(getaddrinfo ENOTFOUND/)
        expect(stdoutWrite).not.toHaveBeenCalled()
        await expectNoCheckout()
    })

    it('leaves no checkout behind when the archive is not one', async () => {
        github.repos.get(SITE).tarball = Buffer.from('not gzip at all')
        expectError(await session.call('validate', { site: SITE }), /The repository octo\/site came as no readable archive/)
        expect(calls).toEqual([])
        await expectNoCheckout()
    })

    it('refuses an archive over the caps, packed or unpacked, the repository\'s and the theme\'s', async () => {
        await session.close()
        session = await connectHosted(github, { checkouts: checkouts({ maxUnpackedBytes: 1024 }) })
        expectError(await session.call('validate', { site: SITE }), /The repository octo\/site unpacks to more than the 1024 bytes/)

        await session.close()
        session = await connectHosted(github, { checkouts: checkouts({ maxTarballBytes: 10 }) })
        expectError(await session.call('validate', { site: SITE }), /larger than the 10 bytes a checkout may have/)
        expect(calls).toEqual([])

        await registry.publish(THEME, '1.0.0')
        await useTarball(themedSite())
        await session.close()
        session = await connectHosted(github, { checkouts: checkouts({ maxThemeBytes: 10 }) })
        expectError(await session.call('validate', { site: SITE }), /The theme package @nera-static\/theme-blog \(1\.0\.0\) is larger than the 10 bytes a checkout may download/)
        await expectNoCheckout()
    })

    it('runs one checkout per user at a time', async () => {
        await registry.publish(THEME, '1.0.0')
        await useTarball(themedSite())
        let release
        let started
        const fetchStarted = new Promise((resolve) => { started = resolve })
        const gate = new Promise((resolve) => { release = resolve })
        const slowRegistry = async (url, options) => {
            started()
            await gate
            return registry.fetch(url, options)
        }
        await session.close()
        session = await connectHosted(github, { checkouts: checkouts({ fetch: slowRegistry }) })
        const first = session.call('validate', { site: SITE })
        await fetchStarted
        expectError(await session.call('validate', { site: SITE }), /Another validate of yours is still running/)
        release()
        expect((await first).isError).toBeFalsy()
        await expectNoCheckout()
    })

    it('refuses a repository that is not a reachable Nera site, before downloading anything', async () => {
        expectError(await session.call('validate', { site: 'octo/other' }), /not one the Nera Static GitHub App can reach/)
        expect(github.requests.some((request) => request.path.includes('/tarball/'))).toBe(false)
    })

    it('is read-only', async () => {
        const { tools } = await session.client.listTools()
        expect(tools.find((tool) => tool.name === 'validate').annotations.readOnlyHint).toBe(true)
    })
})
