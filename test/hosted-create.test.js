import { DEPLOY_WORKFLOW_PATH, renderDeployWorkflow } from '@nera-static/nera'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SignInRequiredError } from '../src/hosted/provider.js'
import { connectHosted, fakeGitHub } from './helpers/fake-github.js'
import { expectError, SITE_PACKAGE, textOf } from './helpers.js'

const NAME = 'my-bakery'
const SITE = `octo/${NAME}`
const FIRST_STEPS = '## First steps\n\n1. Replace the imprint.\n2. Run `npm run dev`.'
/** How the text of every successful `create_site` for `SITE` starts. */
const CREATED_TEXT = 'Created the Nera site "octo/my-bakery" (https://github.com/octo/my-bakery) and started its first deploy: in a minute or two it is public at https://octo.github.io/my-bakery/, for anyone, with its sample pages as they are.'
const LOGO = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe])
const APP_YAML = '# The site\nname: My bakery\nlang: en\n'

/** A site as `siteFiles` of `@nera-static/nera` resolves it: every file with its bytes. */
const siteSet = () => ({
    files: [
        { path: '.claude/skills/nera/SKILL.md', content: Buffer.from('# Nera\n') },
        { path: '.gitignore', content: Buffer.from('node_modules\npublic\n') },
        { path: 'AGENTS.md', content: Buffer.from('# Agents\n') },
        { path: 'CLAUDE.md', content: Buffer.from('@AGENTS.md\n') },
        { path: 'assets/logo.png', content: LOGO },
        { path: 'config/app.yaml', content: Buffer.from(APP_YAML) },
        { path: 'package-lock.json', content: Buffer.from('{"lockfileVersion":3}\n') },
        { path: 'package.json', content: Buffer.from(SITE_PACKAGE) },
        { path: 'pages/index.md', content: Buffer.from('---\nlayout: pages/default.pug\ntitle: Home\n---\n\n# Welcome\n') },
    ],
    firstSteps: FIRST_STEPS,
})

let github
let session
/** The fake `siteFiles` of the test; replaced per test. */
let siteFiles

/** A client whose `create_site` gets its files from the test's `siteFiles`. */
const connect = (options = {}) => connectHosted(github, { siteFiles: (...args) => siteFiles(...args), ...options })

beforeEach(async () => {
    github = fakeGitHub()
    siteFiles = vi.fn(async (projectName, { log }) => {
        log(`✨ Creating ${projectName}...`)
        return siteSet()
    })
    session = await connect()
})

afterEach(async () => {
    await session.close()
})

/** The requests that change something on GitHub, as `METHOD path`. */
const writes = () => github.requests.filter((request) => request.method !== 'GET').map((request) => `${request.method} ${request.path}`)

/** A promise and its `resolve`, to hold a fake `siteFiles` open. */
function deferred() {
    let resolve
    const promise = new Promise((done) => { resolve = done })
    return { promise, resolve }
}

describe('create_site', () => {
    it('creates the repository, switches Pages on and commits the site in one commit on main, in that order', async () => {
        const result = await session.call('create_site', { name: NAME, starter: 'blog', title: 'My bakery', lang: 'en' })
        expect(result.isError).toBeFalsy()

        expect(writes()).toEqual([
            'POST /user/repos',
            `POST /repos/${SITE}/pages`,
            `POST /repos/${SITE}/git/blobs`,
            `POST /repos/${SITE}/git/trees`,
            `POST /repos/${SITE}/git/commits`,
            `PATCH /repos/${SITE}/git/refs/heads/main`,
        ])
        expect(github.requests.find((request) => request.path === '/user/repos').body).toEqual({ name: NAME, private: false, auto_init: true })
        expect(github.repos.get(SITE).pagesBuildType).toBe('workflow')

        // exactly siteFiles' set plus the workflow and config/publish.yaml: the auto_init README is gone
        const committed = github.files(SITE, 'main')
        expect(Object.keys(committed).sort()).toEqual([
            ...siteSet().files.map((file) => file.path), DEPLOY_WORKFLOW_PATH, 'config/publish.yaml',
        ].sort())
        for (const file of siteSet().files.filter((candidate) => candidate.path !== 'config/app.yaml')) {
            expect(github.bytes(SITE, 'main', file.path).equals(file.content), file.path).toBe(true)
        }
        expect(committed['config/app.yaml']).toBe(`${APP_YAML}base_path: /${NAME}\n`)
        expect(committed[DEPLOY_WORKFLOW_PATH]).toBe(await renderDeployWorkflow())
        // the whole history without blobs, which plugin-sitemap's lastmod_from_git needs (nera 1.40.0)
        expect(committed[DEPLOY_WORKFLOW_PATH]).toMatch(/fetch-depth: 0\n\s+filter: blob:none\n/)
        expect(committed['config/publish.yaml']).toMatch(new RegExp(`^repository: ${SITE}$`, 'm'))

        // one commit on the auto_init commit, and its push started the deploy workflow once
        const commit = github.commit(SITE, 'main')
        expect(commit.parents).toHaveLength(1)
        expect(github.commit(SITE, commit.parents[0])).toMatchObject({ parents: [], message: 'Initial commit' })
        expect(github.repos.get(SITE).runs).toHaveLength(1)

        expect(result.structuredContent).toEqual({
            site: SITE,
            url: `https://octo.github.io/${NAME}/`,
            repository: `https://github.com/${SITE}`,
            commit: github.repos.get(SITE).refs.get('main'),
            firstSteps: FIRST_STEPS,
            log: expect.stringContaining(`✨ Creating ${NAME}...`),
        })
        expect(result.structuredContent.log).toMatch(/Creating the public repository my-bakery on GitHub/)
        // the steps end the text, verbatim: a client may hand the model the text alone
        expect(textOf(result)).toBe(`${CREATED_TEXT} Its starter suggests first steps (below, and in firstSteps); ` +
            'follow them with these tools, starting with get_site with site "octo/my-bakery". ' +
            `Call preview to see whether the deploy succeeded.\n\n${FIRST_STEPS}`)
    })

    it('hands siteFiles the official package, the title and language, a stripped environment and the call\'s signal', async () => {
        await session.call('create_site', { name: NAME, starter: 'business', variant: 'werkbank', title: 'Holm & Sons', lang: 'de' })
        expect(siteFiles).toHaveBeenCalledTimes(1)
        const [projectName, options] = siteFiles.mock.calls[0]
        expect(projectName).toBe(NAME)
        expect(options).toEqual({
            starter: '@nera-static/starter-business',
            variant: 'werkbank',
            name: 'Holm & Sons',
            lang: 'de',
            lockfile: true,
            lockfileTimeout: 60_000,
            isolateNpm: true,
            env: {
                NO_COLOR: '1',
                npm_config_logs_max: '0',
                npm_config_logs_dir: '/nonexistent/nera-mcp/logs',
                ...(process.env.PATH === undefined ? {} : { PATH: process.env.PATH }),
            },
            signal: expect.any(AbortSignal),
            log: expect.any(Function),
        })
    })

    it('takes a starter by its package name, and none for the minimal site', async () => {
        expect((await session.call('create_site', { name: 'one', starter: '@nera-static/starter-blank' })).isError).toBeFalsy()
        expect((await session.call('create_site', { name: 'two' })).isError).toBeFalsy()
        expect(siteFiles.mock.calls.map(([, options]) => options.starter)).toEqual(['@nera-static/starter-blank', undefined])
    })

    it('takes a name of exactly 100 characters, the longest GitHub takes', async () => {
        const name = 'a'.repeat(100)
        const result = await session.call('create_site', { name })
        expect(result.isError).toBeFalsy()
        expect(result.structuredContent.site).toBe(`octo/${name}`)
    })

    it('returns a site the other tools take', async () => {
        siteFiles = async () => ({ files: siteSet().files, firstSteps: null })
        const created = await session.call('create_site', { name: NAME })
        expect(created.structuredContent.firstSteps).toBeNull()
        expect(textOf(created)).toBe(`${CREATED_TEXT} Call get_site with site "octo/my-bakery" to see its pages, ` +
            'then edit them with write_page. Call preview to see whether the deploy succeeded.')
        const listed = await session.call('list_sites')
        expect(listed.structuredContent.sites.map((site) => site.site)).toEqual([SITE])
        const preview = await session.call('preview', { site: SITE })
        const { url, commit } = created.structuredContent
        expect(preview.structuredContent).toMatchObject({ url, run: { sha: commit } })
    })

    it('leaves base_path out for the account\'s own <login>.github.io site', async () => {
        siteFiles = async () => {
            const site = siteSet()
            site.files.find((file) => file.path === 'config/app.yaml').content = Buffer.from(`${APP_YAML}base_path: /old\n`)
            return site
        }
        const result = await session.call('create_site', { name: 'octo.github.io' })
        expect(result.structuredContent).toMatchObject({ site: 'octo/octo.github.io', url: 'https://octo.github.io/' })
        expect(github.files('octo/octo.github.io', 'main')['config/app.yaml']).toBe(APP_YAML)
    })

    it('renames another default branch to main before the commit', async () => {
        github.defaultBranch = 'trunk'
        const result = await session.call('create_site', { name: NAME })
        expect(result.isError).toBeFalsy()
        const changes = writes()
        expect(changes.indexOf(`POST /repos/${SITE}/branches/trunk/rename`)).toBe(1)
        expect(changes.at(-1)).toBe(`PATCH /repos/${SITE}/git/refs/heads/main`)
        const repo = github.repos.get(SITE)
        expect([...repo.refs.keys()]).toEqual(['main'])
        expect(repo.defaultBranch).toBe('main')
        expect(repo.refs.get('main')).toBe(result.structuredContent.commit)
        expect(repo.runs).toHaveLength(1)
        expect(result.structuredContent.log).toMatch(/Renamed the branch trunk to main\./)
    })
})

describe('create_site refuses, before anything runs', () => {
    /** Neither the file set nor GitHub nor the sign-in was asked. */
    function expectNothingRan() {
        expect(siteFiles).not.toHaveBeenCalled()
        expect(github.requests).toEqual([])
        expect(session.tokenRequests).toEqual([])
    }

    it('a starter that is not an official one', async () => {
        for (const starter of ['./starter', '/etc', '../nera-starter-blog', 'github:octo/starter', 'https://github.com/octo/starter', 'nera-starter-x', '@evil/starter-blog', '@nera-static/starter-nope', '@nera-static/starter-blog@1.0.0', 'Blog', '']) {
            expectError(
                await session.call('create_site', { name: NAME, starter }),
                /is not an official Nera starter\. Pass one of `ansitz`, `blank`, `blog`, .* or leave `starter` out/,
            )
        }
        expectNothingRan()
    })

    it('a name that is no repository and package name', async () => {
        for (const name of ['', '.', '..', '../up', 'a/b', 'my site', '-dash', '.hidden', '_private', 'bäckerei']) {
            expectError(await session.call('create_site', { name }), /Invalid site name ".*"\. It names the GitHub repository and the site's package/)
        }
        expectNothingRan()
    })

    it('a name GitHub does not take, though the project name rule does', async () => {
        for (const name of ['site.git', 'site.GIT', 'a'.repeat(101)]) {
            const result = await session.call('create_site', { name })
            expect(result.isError).toBe(true)
            expect(textOf(result)).toContain(`Invalid site name "${name}". It names the GitHub repository`)
            expect(textOf(result)).toContain('at most 100 characters and not ending in `.git`')
        }
        expectNothingRan()
    })

    it('a variant without a starter', async () => {
        expectError(await session.call('create_site', { name: NAME, variant: 'werkbank' }), /`variant` needs `starter`/)
        expectNothingRan()
    })

    it('a lost sign-in, before the files are made', async () => {
        await session.close()
        session = await connect({ githubToken: async () => { throw new SignInRequiredError('The GitHub sign-in has expired. Sign in again.') } })
        expectError(await session.call('create_site', { name: NAME }), /sign-in has expired/)
        expect(siteFiles).not.toHaveBeenCalled()
        expect(github.requests).toEqual([])
    })
})

describe('create_site fails without a repository', () => {
    it('when siteFiles fails: nothing is asked of GitHub', async () => {
        siteFiles = async () => { throw new Error('The starter "blog" has no variant "nope".') }
        const result = await session.call('create_site', { name: NAME, starter: 'blog', variant: 'nope' })
        expect(result.isError).toBe(true)
        expect(textOf(result)).toContain('Creating the site\'s files failed: The starter "blog" has no variant "nope".\nNothing was created on GitHub.')
        expect(github.requests).toEqual([])
        expect(github.repos.size).toBe(0)
    })

    it.each([
        [
            'registry_timeout',
            'The npm registry did not answer within 60 s.',
            'Wait a few minutes, then call create_site again with the same arguments.',
        ],
        [
            'registry_failed',
            'npm could not lock the site\'s dependencies: code E503',
            'This is usually the npm registry and not an argument of the call: wait a few minutes, then call ' +
                'create_site again.',
        ],
    ])('when npm fails at the lockfile (%s): says to wait, and asks nothing of GitHub', async (code, message, hint) => {
        siteFiles = async () => { throw Object.assign(new Error(message), { code }) }
        const result = await session.call('create_site', { name: NAME, starter: 'blog' })
        expect(result.isError).toBe(true)
        expect(textOf(result)).toBe(`Creating the site's files failed: ${message}\nNothing was created on GitHub. ` +
            hint)
        expect(github.requests).toEqual([])
    })

    it('when a file comes without content, or the set without config/app.yaml', async () => {
        siteFiles = async () => ({ files: [...siteSet().files, { path: 'assets/odd.bin', content: 42 }], firstSteps: null })
        expectError(await session.call('create_site', { name: NAME }), /the file "assets\/odd\.bin" came without its content\. Nothing was created on GitHub/)
        siteFiles = async () => ({ files: siteSet().files.filter((file) => file.path !== 'config/app.yaml'), firstSteps: null })
        expectError(await session.call('create_site', { name: NAME }), /the site has no config\/app\.yaml\. Nothing was created on GitHub/)
        expect(github.requests).toEqual([])
    })

    it('when the account already has a repository of that name, in the tool\'s own words', async () => {
        github.addRepo(SITE, { 'README.md': '# Mine\n' })
        const result = await session.call('create_site', { name: NAME })
        expect(result.isError).toBe(true)
        expect(textOf(result)).toContain('You already have a GitHub repository named "my-bakery", so nothing was created. Call create_site again with another name')
        expect(textOf(result)).not.toMatch(/--repo|nera publish/)
        expect(writes()).toEqual(['POST /user/repos'])
        expect(github.files(SITE, 'main')).toEqual({ 'README.md': '# Mine\n' })
    })

    it('when the GitHub App may not create repositories, naming where to install it', async () => {
        github.intercept = (request) => (request.path === '/user/repos'
            ? Response.json({ message: 'Resource not accessible by integration' }, { status: 403 })
            : undefined)
        const result = await session.call('create_site', { name: NAME })
        expect(result.isError).toBe(true)
        expect(textOf(result)).toContain('GitHub did not let the Nera Static GitHub App create the repository "my-bakery", so nothing was created. Ask the user to install the app')
        expect(textOf(result)).toContain('at https://github.com/apps/nera-static/installations/new')
        expect(textOf(result)).not.toMatch(/--repo|nera publish/)
        expect(writes()).toEqual(['POST /user/repos'])
    })

    it('when GitHub fails the creation otherwise, with GitHub\'s reason and without the token', async () => {
        github.intercept = (request) => (request.path === '/user/repos'
            ? Response.json({ message: `Server Error for ${github.token}` }, { status: 500 })
            : undefined)
        const result = await session.call('create_site', { name: NAME })
        expectError(result, /GitHub refused POST \/user\/repos: Server Error for \[token\]/)
        expect(JSON.stringify(result)).not.toContain(github.token)
    })
})

describe('create_site fails after the repository was created', () => {
    it('names the repository when Pages cannot be switched on, and commits nothing', async () => {
        github.intercept = (request) => (request.method === 'POST' && request.path.endsWith('/pages')
            ? Response.json({ message: `Server Error for ${github.token}` }, { status: 500 })
            : undefined)
        const result = await session.call('create_site', { name: NAME })
        expect(result.isError).toBe(true)
        expect(textOf(result)).toContain('The repository octo/my-bakery was created on GitHub (https://github.com/octo/my-bakery), but setting the site up in it failed: GitHub refused POST /repos/octo/my-bakery/pages: Server Error for [token]\nThe repository is still there, without the site. Ask the user to delete it on GitHub')
        expect(textOf(result)).toContain('or call create_site with another name.')
        expect(JSON.stringify(result)).not.toContain(github.token)
        // nothing is rolled back and nothing committed
        expect(github.files(SITE, 'main')).toEqual({ 'README.md': `# ${NAME}\n` })
        expect(github.requests.some((request) => request.method === 'DELETE')).toBe(false)
    })

    it('says how to sign in again when GitHub no longer accepts the sign-in, next to what to do with the repository', async () => {
        github.intercept = (request) => (request.method === 'POST' && request.path.endsWith('/pages')
            ? Response.json({ message: `Bad credentials for ${github.token}` }, { status: 401 })
            : undefined)
        const result = await session.call('create_site', { name: NAME })
        expect(result.isError).toBe(true)
        expect(textOf(result)).toContain('The repository octo/my-bakery was created on GitHub (https://github.com/octo/my-bakery), but setting the site up in it failed: GitHub refused POST /repos/octo/my-bakery/pages: Bad credentials for [token] Sign in again: remove the Nera connector in your AI assistant and connect it once more.\nThe repository is still there, without the site. Ask the user to delete it on GitHub')
        expect(textOf(result)).toContain('or call create_site with another name.')
        expect(JSON.stringify(result)).not.toContain(github.token)
        expect(github.files(SITE, 'main')).toEqual({ 'README.md': `# ${NAME}\n` })
    })

    it('names the repository when the commit fails, or the branch cannot be renamed', async () => {
        github.intercept = (request) => (request.path.endsWith('/git/trees')
            ? Response.json({ message: 'Server Error' }, { status: 502 })
            : undefined)
        expectError(await session.call('create_site', { name: NAME }), /The repository octo\/my-bakery was created on GitHub .* failed: GitHub refused POST \/repos\/octo\/my-bakery\/git\/trees: Server Error/)
        expect(github.files(SITE, 'main')).toEqual({ 'README.md': `# ${NAME}\n` })

        github.defaultBranch = 'trunk'
        github.intercept = (request) => (request.path.endsWith('/rename')
            ? Response.json({ message: 'Resource not accessible by integration' }, { status: 403 })
            : undefined)
        const result = await session.call('create_site', { name: 'second' })
        expect(result.isError).toBe(true)
        expect(textOf(result)).toContain('The repository octo/second was created on GitHub')
        expect(textOf(result)).toContain('failed: GitHub refused POST /repos/octo/second/branches/trunk/rename')
        // Pages was not switched on for a repository without main
        expect(github.repos.get('octo/second').pagesUrl).toBeNull()
    })

    it('names the repository when config/app.yaml is no YAML mapping', async () => {
        siteFiles = async () => {
            const site = siteSet()
            site.files.find((file) => file.path === 'config/app.yaml').content = Buffer.from('- a list\n')
            return site
        }
        expectError(await session.call('create_site', { name: NAME }), /The repository octo\/my-bakery was created on GitHub .* failed: config\/app\.yaml must be a mapping/)
    })
})

describe('one create_site per user at a time', () => {
    /** A `siteFiles` that says when it was called and resolves when the test lets it. */
    function heldSiteFiles() {
        const called = deferred()
        const release = deferred()
        siteFiles = async () => {
            called.resolve()
            await release.promise
            return siteSet()
        }
        return { called: called.promise, release: release.resolve }
    }

    it('refuses a second call while the first runs, also on another connection, and takes the next one afterwards', async () => {
        const held = heldSiteFiles()
        const first = session.call('create_site', { name: 'first' })
        await held.called
        const refusal = 'Another create_site of yours is still running. Wait for its result, then call create_site again.'
        const second = await session.call('create_site', { name: 'second' })
        expect(second.isError).toBe(true)
        expect(textOf(second)).toBe(refusal)
        // every /mcp request builds a server of its own: the lock is the process's
        const other = await connect()
        expect(textOf(await other.call('create_site', { name: 'second' }))).toBe(refusal)
        await other.close()
        expect(github.requests).toEqual([])

        held.release()
        expect((await first).structuredContent.site).toBe('octo/first')
        expect((await session.call('create_site', { name: 'second' })).structuredContent.site).toBe('octo/second')
    })

    it('does not hold up another user', async () => {
        const held = heldSiteFiles()
        const first = session.call('create_site', { name: 'first' })
        await held.called
        siteFiles = async () => siteSet()
        const other = await connect({ userId: 'user-2' })
        expect((await other.call('create_site', { name: 'theirs' })).structuredContent.site).toBe('octo/theirs')
        await other.close()
        held.release()
        expect((await first).isError).toBeFalsy()
    })

    it('frees the user after every failure', async () => {
        const failures = [
            // a refused input, a lost sign-in aside: checked before the lock is taken
            async () => { siteFiles = async () => { throw new Error('npm is offline') } },
            async () => { github.addRepo(SITE, {}) },
            async () => {
                github.repos.delete(SITE)
                github.installations.length = 0
                github.intercept = (request) => (request.path.endsWith('/pages') ? Response.json({ message: 'Server Error' }, { status: 500 }) : undefined)
            },
        ]
        for (const arrange of failures) {
            siteFiles = async () => siteSet()
            await arrange()
            expect((await session.call('create_site', { name: NAME })).isError).toBe(true)
        }
        await session.close()
        session = await connect({ githubToken: async () => { throw new SignInRequiredError('The GitHub sign-in has expired.') } })
        expect((await session.call('create_site', { name: NAME })).isError).toBe(true)
        await session.close()

        github = fakeGitHub()
        siteFiles = async () => siteSet()
        session = await connect()
        expect((await session.call('create_site', { name: NAME })).isError).toBeFalsy()
    })
})

describe('the token', () => {
    it('is in no result and in no log line', async () => {
        const result = await session.call('create_site', { name: NAME, starter: 'blog' })
        expect(result.isError).toBeFalsy()
        expect(JSON.stringify(result)).not.toContain(github.token)
        expect(JSON.stringify(siteFiles.mock.calls[0][1])).not.toContain(github.token)
    })
})
