import { existsSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkoutEnv, NPM_REGISTRY, registryEnv } from '../src/hosted/checkout.js'
import { SignInRequiredError } from '../src/hosted/provider.js'
import { connectHosted, fakeGitHub } from './helpers/fake-github.js'
import { expectError, SITE_PACKAGE, textOf } from './helpers.js'

const SITE = 'octo/site'
const DRAFT = 'nera-draft'
const PLUGIN = '@nera-static/plugin-tags'
const VENDOR = 'theme/views/vendor/plugin-tags'
const LOCK = '{"lockfileVersion":3,"packages":{}}\n'
/** Not UTF-8, so a change of the bytes on the way would show. */
const TEMPLATE_BYTES = Buffer.from([0x70, 0x20, 0xff, 0xfe, 0x00, 0x0a])

/** A Nera site's files, as `nera new` leaves them. */
const SITE_FILES = {
    'package.json': SITE_PACKAGE,
    'package-lock.json': LOCK,
    'config/app.yaml': 'name: My site\nlang: en\n',
    'pages/index.md': '---\nlayout: pages/default.pug\n---\n\n# Welcome\n',
    'theme/views/pages/default.pug': 'p= meta.title\n',
}

/** The files `pluginFiles` changes in such a site: one of each of the four kinds. */
const changedFiles = () => [
    { path: 'package.json', content: Buffer.from(SITE_PACKAGE.replace('"dependencies":{', `"dependencies":{"${PLUGIN}":"^3.1.0",`)) },
    { path: 'package-lock.json', content: Buffer.from('{"lockfileVersion":3,"packages":{"plugin":{}}}\n') },
    { path: 'config/tags.yaml', content: Buffer.from('meta_property_name: tags\n') },
    { path: `${VENDOR}/tag-cloud.pug`, content: TEMPLATE_BYTES },
]

/** What `pluginFiles` of `@nera-static/nera` resolves to, with `overrides`. */
const added = (overrides = {}) => ({
    plugin: PLUGIN,
    version: '3.1.0',
    config: { file: 'config/tags.yaml', status: 'copied' },
    templates: 'published',
    files: changedFiles(),
    ...overrides,
})

let github
let session
/** The fake `pluginFiles` of the test; replaced per test. */
let pluginFiles

/** A client whose `add_plugin` gets its files from the test's `pluginFiles`. */
const connect = (options = {}) => connectHosted(github, {
    pluginFiles: (...args) => pluginFiles(...args), ...options,
})

/** Replaces the test's site by one with `files`. */
async function useSite(files) {
    await session.close()
    github = fakeGitHub()
    github.addRepo(SITE, files)
    session = await connect()
}

beforeEach(async () => {
    github = fakeGitHub()
    github.addRepo(SITE, SITE_FILES)
    pluginFiles = vi.fn(async (spec, { log }) => {
        log(`Resolving ${spec}...`)
        return added()
    })
    session = await connect()
})

afterEach(async () => {
    vi.unstubAllEnvs()
    await session.close()
})

const add = (plugin = 'tags', options = {}) => session.call('add_plugin', { site: SITE, plugin, ...options })

/** The head of a branch, undefined while there is none. */
const headOf = (branch) => github.repos.get(SITE).refs.get(branch)

/** The requests that change something on GitHub, as `METHOD path`. */
const writes = () => github.requests.filter((request) => request.method !== 'GET').map((request) => `${request.method} ${request.path}`)

/** Starts the draft from `main` with one commit, as an earlier write would. */
function startDraft() {
    github.repos.get(SITE).refs.set(DRAFT, headOf('main'))
    return github.pushFile(SITE, DRAFT, 'pages/about.md', '---\nlayout: pages/default.pug\n---\nAbout\n')
}

/** A promise and its `resolve`, to hold a fake `pluginFiles` open. */
function deferred() {
    let resolve
    const promise = new Promise((done) => { resolve = done })
    return { promise, resolve }
}

/** Expects the draft to be exactly one commit on `base`, with the plugin's files and nothing else changed. */
function expectOneCommit(result, base, before) {
    expect(result.isError, textOf(result)).toBeFalsy()
    const commit = headOf(DRAFT)
    expect(result.structuredContent.commit).toBe(commit)
    expect(github.commit(SITE, commit)).toMatchObject({ parents: [base], message: `Add the plugin ${PLUGIN}` })
    const after = github.files(SITE, DRAFT)
    const changed = changedFiles().map((file) => file.path)
    expect(Object.keys(after).sort()).toEqual([...new Set([...Object.keys(before), ...changed])].sort())
    for (const { path, content } of changedFiles()) {
        expect(github.bytes(SITE, DRAFT, path).equals(content), path).toBe(true)
    }
    for (const path of Object.keys(before).filter((file) => !changed.includes(file))) {
        expect(after[path], path).toBe(before[path])
    }
}

describe('add_plugin', () => {
    it('starts the draft from main and commits dependency, lockfile, config and templates once', async () => {
        const main = headOf('main')
        const before = github.files(SITE, 'main')
        const result = await add()
        expectOneCommit(result, main, before)
        expect(writes().filter((request) => request.endsWith('/git/commits'))).toHaveLength(1)
        // nothing goes live
        expect(headOf('main')).toBe(main)
        expect(result.structuredContent).toEqual({
            site: SITE,
            plugin: PLUGIN,
            version: '3.1.0',
            config: { file: 'config/tags.yaml', status: 'copied' },
            templates: 'published',
            files: changedFiles().map((file) => file.path),
            commit: headOf(DRAFT),
            branch: DRAFT,
            log: `Resolving ${PLUGIN}...`,
        })
        expect(textOf(result)).toBe(`Added ${PLUGIN} 3.1.0 to octo/site. Its configuration is in config/tags.yaml. ` +
            'Its templates are in the site\'s views/vendor folder and take effect once a layout includes them. ' +
            'Nothing is live yet: the change waits on the draft branch nera-draft. Call validate to check the site, ' +
            'then publish to put the draft live.')
    })

    it('commits onto an existing draft and reads the site from it', async () => {
        const draft = startDraft()
        const main = headOf('main')
        const before = github.files(SITE, DRAFT)
        expectOneCommit(await add(), draft, before)
        expect(headOf('main')).toBe(main)
        expect(pluginFiles.mock.calls[0][1].paths).toContain('pages/about.md')
    })

    it('says so when the site keeps its own config and templates', async () => {
        pluginFiles = async () => added({
            config: { file: 'config/tags.yaml', status: 'kept' }, templates: 'kept', files: changedFiles().slice(0, 2),
        })
        const result = await add()
        expect(result.structuredContent).toMatchObject({
            config: { status: 'kept' }, templates: 'kept', files: ['package.json', 'package-lock.json'],
        })
        expect(textOf(result)).toContain('The site\'s own config/tags.yaml was kept. The site\'s own copies of its templates were kept.')
        expect(Object.keys(github.files(SITE, DRAFT)).sort()).toEqual(Object.keys(SITE_FILES).sort())
    })

    it('commits nothing and starts no draft when nothing changed', async () => {
        pluginFiles = async () => added({
            config: { file: 'config/tags.yaml', status: 'kept' }, templates: 'kept', files: [],
        })
        const result = await add()
        expect(result.isError).toBeFalsy()
        expect(result.structuredContent).toMatchObject({ files: [], commit: null, branch: 'main' })
        expect(textOf(result)).toMatch(/already has @nera-static\/plugin-tags 3\.1\.0; nothing changed/)
        expect(headOf(DRAFT)).toBeUndefined()
        expect(writes()).toEqual([])

        const draft = startDraft()
        expect((await add()).structuredContent).toMatchObject({ commit: null, branch: DRAFT })
        expect(headOf(DRAFT)).toBe(draft)
    })

    it('takes the plugin by its three names', async () => {
        for (const plugin of ['tags', 'plugin-tags', PLUGIN]) await add(plugin)
        expect(pluginFiles.mock.calls.map(([spec]) => spec)).toEqual([PLUGIN, PLUGIN, PLUGIN])
    })
})

describe('what pluginFiles gets', () => {
    it('every file of the site, symbolic links too, but no folder', async () => {
        await useSite({ ...SITE_FILES, 'config/tags.yaml': { symlink: '../shared.yaml' } })
        await add()
        expect([...pluginFiles.mock.calls[0][1].paths].sort()).toEqual([...Object.keys(SITE_FILES), 'config/tags.yaml'].sort())
    })

    it('the files as they were when the call began, also when the branch moves meanwhile', async () => {
        const large = `{"padding":"${'x'.repeat(2 * 1024 * 1024)}"}`
        await useSite({ ...SITE_FILES, 'package-lock.json': large })
        const read = {}
        pluginFiles = async (spec, options) => {
            github.pushFile(SITE, 'main', 'package.json', '{}')
            for (const file of ['package.json', 'package-lock.json']) read[file] = (await options.read(file)).toString()
            return added()
        }
        await add()
        // a lockfile is often larger than what read_file returns
        expect(read).toEqual({ 'package.json': SITE_PACKAGE, 'package-lock.json': large })
    })

    it('an error for a lockfile that is a symbolic link, which fails the call', async () => {
        await useSite({ ...SITE_FILES, 'package-lock.json': { symlink: 'config/app.yaml' } })
        pluginFiles = async (spec, options) => options.read('package-lock.json')
        expectError(await add(), /"package-lock\.json" is a symbolic link .*\nNothing was committed/s)
        expect(writes()).toEqual([])
    })

    it('an environment that holds npm to the registry, without a token or a setting of the server', async () => {
        vi.stubEnv('NERA_MCP_TOKEN_KEY', 'never-pass-this')
        vi.stubEnv('GITHUB_TOKEN', 'never-pass-this')
        vi.stubEnv('npm_config_registry', 'https://registry.example/')
        await add()
        const { env } = pluginFiles.mock.calls[0][1]
        expect(env).toEqual({
            ...checkoutEnv(),
            npm_config_registry: 'https://registry.npmjs.org/',
            npm_config_proxy: 'http://127.0.0.1:9',
            npm_config_https_proxy: 'http://127.0.0.1:9',
            npm_config_noproxy: 'registry.npmjs.org',
            npm_config_git: expect.any(String),
            npm_config_userconfig: expect.any(String),
            npm_config_globalconfig: expect.any(String),
            npm_config_fetch_retries: '1',
            npm_config_fetch_retry_mintimeout: '1000',
            npm_config_fetch_retry_maxtimeout: '5000',
            npm_config_fetch_timeout: '30000',
        })
        expect(JSON.stringify(env)).not.toMatch(/never-pass-this|NERA_MCP|registry\.example/)
        expect(JSON.stringify(env)).not.toContain(github.token)
        // npm refuses to load the same file as user and global config
        const files = [env.npm_config_git, env.npm_config_userconfig, env.npm_config_globalconfig]
        expect(new Set(files).size).toBe(3)
        expect(files.filter((file) => existsSync(file))).toEqual([])
    })

    it('60 seconds for the lockfile, and no isolateNpm, which would drop that environment', async () => {
        await add()
        const options = pluginFiles.mock.calls[0][1]
        expect(options.lockfileTimeout).toBe(60_000)
        expect(options).not.toHaveProperty('isolateNpm')
    })

    it('a signal that aborts when the call is cancelled', async () => {
        const called = deferred()
        const aborted = deferred()
        pluginFiles = (spec, { signal }) => new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => {
                aborted.resolve()
                reject(signal.reason)
            }, { once: true })
            called.resolve()
        })
        const controller = new AbortController()
        const pending = session.client.callTool({ name: 'add_plugin', arguments: { site: SITE, plugin: 'tags' } }, undefined, { signal: controller.signal })
        pending.catch(() => {})
        await called.promise
        controller.abort()
        await expect(pending).rejects.toThrow()
        await aborted.promise
        // the user is free again, and nothing was written
        pluginFiles = async () => added()
        await vi.waitFor(async () => expect((await add()).isError).toBeFalsy())
        expect(writes().filter((request) => request.endsWith('/git/commits'))).toHaveLength(1)
    })
})

describe('registryEnv', () => {
    it('keeps the PATH and names the registry the hosted validate uses', () => {
        const env = registryEnv({ PATH: '/bin', HTTPS_PROXY: 'http://proxy.example', HOME: '/home/forge' })
        expect(env).toMatchObject({ PATH: '/bin', NO_COLOR: '1', npm_config_registry: NPM_REGISTRY })
        expect(env).not.toHaveProperty('HOME')
        expect(env).not.toHaveProperty('HTTPS_PROXY')
    })

    it('lets npm write no debug log, which would keep the site\'s name and dependencies, and delete none', () => {
        expect(registryEnv({ PATH: '/bin' })).toMatchObject({
            npm_config_logs_max: '0',
            npm_config_logs_dir: '/nonexistent/nera-mcp/logs',
        })
    })
})

describe('add_plugin commits nothing when the site changed while npm ran', () => {
    const CONFLICT = 'octo/site changed on GitHub while @nera-static/plugin-tags was being resolved, so nothing ' +
        'was committed. Call add_plugin again.'

    it('main moved, so the new draft starts from a newer commit than the one read', async () => {
        let pushed
        pluginFiles = async () => {
            pushed = github.pushFile(SITE, 'main', 'package.json', SITE_PACKAGE.replace('my-site', 'renamed'))
            return added()
        }
        const result = await add()
        expect(result.isError).toBe(true)
        expect(textOf(result)).toBe(CONFLICT)
        expect(headOf('main')).toBe(pushed)
        // the draft holds no commit of its own
        expect(headOf(DRAFT)).toBe(pushed)

        // the next call works on the newer commit
        pluginFiles = async () => added()
        expect((await add()).isError).toBeFalsy()
        expect(github.commit(SITE, DRAFT).parents).toEqual([pushed])
    })

    it('the draft moved', async () => {
        startDraft()
        let pushed
        pluginFiles = async () => {
            pushed = github.pushFile(SITE, DRAFT, 'package.json', SITE_PACKAGE.replace('my-site', 'renamed'))
            return added()
        }
        expect(textOf(await add())).toBe(CONFLICT)
        expect(headOf(DRAFT)).toBe(pushed)
    })

    it('the draft was published, so its branch is gone', async () => {
        const draft = startDraft()
        const { refs } = github.repos.get(SITE)
        pluginFiles = async () => {
            refs.set('main', draft)
            refs.delete(DRAFT)
            return added()
        }
        expect(textOf(await add())).toBe(CONFLICT)
        expect(headOf('main')).toBe(draft)
        expect(headOf(DRAFT)).toBeUndefined()
    })

    it('another call started the draft and committed to it', async () => {
        let pushed
        pluginFiles = async () => {
            pushed = startDraft()
            return added()
        }
        expect(textOf(await add())).toBe(CONFLICT)
        expect(headOf(DRAFT)).toBe(pushed)
    })
})

describe('add_plugin refuses, before npm runs', () => {
    afterEach(() => {
        expect(pluginFiles).not.toHaveBeenCalled()
        expect(writes()).toEqual([])
    })

    it('anything that is not an official plugin, before GitHub is asked', async () => {
        for (const plugin of ['', '@evil/plugin-tags', 'tags@1.0.0', '../tags', 'https://example.com/tags.tgz', 'plugin-utils']) {
            expectError(await add(plugin), /is not a Nera plugin\. .*list_plugins/)
        }
        expect(github.requests).toEqual([])
    })

    it('a repository that is no Nera site, and one the user cannot reach', async () => {
        github.addRepo('octo/app', { 'package.json': '{"dependencies":{"express":"^5.0.0"}}' })
        expectError(await add('tags', { site: 'octo/app' }), /is not a Nera site/)
        expectError(await add('tags', { site: 'octo/other' }), /is not one the Nera Static GitHub App can reach/)
    })

    it('a repository GitHub does not list in full', async () => {
        github.intercept = (request) => (request.path.includes('/git/trees/')
            ? Response.json({ tree: [], truncated: true })
            : undefined)
        expectError(await add(), /too large for GitHub to list in full.*Nothing was committed/)
    })

    it('a site with an npm-shrinkwrap.json', async () => {
        await useSite({ ...SITE_FILES, 'npm-shrinkwrap.json': LOCK })
        expectError(await add(), /has an npm-shrinkwrap\.json, which npm uses instead of package-lock\.json/)
    })

    it('a lost sign-in', async () => {
        await session.close()
        session = await connect({ githubToken: async () => { throw new SignInRequiredError('The GitHub sign-in has expired.') } })
        expectError(await add(), /sign-in has expired/)
    })
})

describe('add_plugin refuses, before it writes', () => {
    afterEach(() => {
        expect(writes()).toEqual([])
        expect(headOf(DRAFT)).toBeUndefined()
    })

    it('a file below a symbolic link or below a file', async () => {
        await useSite({ ...SITE_FILES, 'theme/views/vendor': { symlink: '../../shared' } })
        expectError(await add(), /tag-cloud\.pug" is below theme\/views\/vendor, which is a symbolic link/)
        await useSite({ ...SITE_FILES, 'theme/views/vendor': 'a file' })
        expectError(await add(), /is below theme\/views\/vendor, which is a file/)
    })

    it('a file where the repository has a folder', async () => {
        await useSite({ ...SITE_FILES, 'config/tags.yaml/old.yaml': 'a: 1\n' })
        expectError(await add(), /"config\/tags\.yaml" is a folder in the repository/)
    })

    it('a failure of pluginFiles, in the tool\'s own words', async () => {
        pluginFiles = async () => { throw new Error('Downloading failed.\nCheck your network connection, then call pluginFiles again.') }
        const result = await add()
        expect(result.isError).toBe(true)
        expect(textOf(result)).toBe(`Adding ${PLUGIN} failed: Downloading failed.\nCheck your network connection, ` +
            'then call add_plugin again.\nNothing was committed to octo/site. Fix what the message names (or wait, ' +
            'when the npm registry did not answer), then call add_plugin again.')
    })

    it.each([
        ['registry_timeout', 'The npm registry did not answer within 60 s.', 'Wait a few minutes, then call add_plugin again.'],
        [
            'registry_failed',
            'npm could not lock the site\'s dependencies: code ERESOLVE',
            'Fix what the message names (or wait, when the npm registry did not answer), then call add_plugin again.',
        ],
    ])('npm\'s failure at the lockfile (%s), with what to do about it', async (code, reason, hint) => {
        const message = `Resolving ${PLUGIN} failed: ${reason}`
        pluginFiles = async () => { throw Object.assign(new Error(message), { code }) }
        const result = await add()
        expect(result.isError).toBe(true)
        expect(textOf(result)).toBe(`Adding ${PLUGIN} failed: ${message}\nNothing was committed to octo/site. ${hint}`)
    })

    it('a sign-in GitHub no longer accepts while the files are read, with how to sign in again', async () => {
        pluginFiles = async (spec, options) => {
            github.intercept = () => Response.json({ message: 'Bad credentials' }, { status: 401 })
            await options.read('package-lock.json')
        }
        const result = await add()
        expectError(result, /Bad credentials Sign in again/)
        expect(JSON.stringify(result)).not.toContain(github.token)
    })
})

describe('one add_plugin per user at a time', () => {
    it('refuses a second call, also on another connection, but not another user\'s', async () => {
        const called = deferred()
        const release = deferred()
        pluginFiles = async () => {
            called.resolve()
            await release.promise
            return added()
        }
        const first = add()
        await called.promise
        // every /mcp request builds a server of its own: the lock is the process's
        const other = await connect()
        for (const result of [await add(), await other.call('add_plugin', { site: SITE, plugin: 'tags' })]) {
            expect(result.isError).toBe(true)
            expect(textOf(result)).toBe('Another add_plugin of yours is still running. Wait for its result, then call add_plugin again.')
        }
        await other.close()

        pluginFiles = async () => added({ files: [] })
        const theirs = await connect({ userId: 'user-2' })
        expect((await theirs.call('add_plugin', { site: SITE, plugin: 'tags' })).isError).toBeFalsy()
        await theirs.close()

        release.resolve()
        expect((await first).isError).toBeFalsy()
        expect((await add()).isError).toBeFalsy()
    })

    it('frees the user after a failure', async () => {
        pluginFiles = async () => { throw new Error('npm is offline') }
        expect((await add()).isError).toBe(true)
        pluginFiles = async () => added()
        expect((await add()).isError).toBeFalsy()
    })
})
