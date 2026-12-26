import { createRepository, enablePages } from '@nera-static/nera'
import { beforeEach, describe, expect, it } from 'vitest'
import { GitHubError } from '../src/hosted/github.js'
import { BASE_BRANCH, createRepoClient, DRAFT_BRANCH, repoName, repoPath } from '../src/hosted/repo.js'
import { ToolError } from '../src/results.js'
import { API, fakeGitHub } from './helpers/fake-github.js'

const SITE = 'octo/site'
const FILES = {
    'package.json': '{"dependencies":{"@nera-static/nera":"^1.27.0"}}\n',
    'config/app.yaml': 'name: Site\n',
    'pages/index.md': '---\nlayout: pages/default.pug\n---\n\n# Home\n',
}

let github
let client

beforeEach(() => {
    github = fakeGitHub()
    github.addRepo(SITE, FILES)
    client = createRepoClient({ token: github.token, fetch: github.fetch, apiUrl: API })
})

/** The error a promise rejects with. */
async function rejection(promise) {
    try {
        await promise
    } catch (error) {
        return error
    }
    throw new Error('expected the promise to reject')
}

/** Answers the first `count` requests matching `method` and `path` with `respond()`. */
function interceptFirst(count, method, path, respond) {
    let left = count
    github.intercept = async (request) => {
        if (left > 0 && request.method === method && request.path === path) {
            left -= 1
            return respond(request)
        }
        return undefined
    }
}

describe('repoPath', () => {
    it('accepts relative POSIX paths unchanged', () => {
        expect(repoPath('pages/about.md')).toBe('pages/about.md')
        expect(repoPath('.neraignore')).toBe('.neraignore')
        expect(repoPath('theme/views/my..file.pug')).toBe('theme/views/my..file.pug')
    })

    it.each([
        ['', /is empty/],
        ['/etc/passwd', /is absolute/],
        ['../secret', /"\." or "\.\." segments/],
        ['pages/../../x', /"\." or "\.\." segments/],
        ['pages/..', /"\." or "\.\." segments/],
        ['./pages/a.md', /"\." or "\.\." segments/],
        ['pages\\about.md', /backslash/],
        ['pages//about.md', /empty segment/],
        ['pages/', /empty segment/],
        ['pages/a\nb.md', /control character/],
        ['pages/a\u007fb.md', /control character/],
    ])('refuses %j', (input, message) => {
        expect(() => repoPath(input)).toThrow(ToolError)
        expect(() => repoPath(input)).toThrow(message)
    })
})

describe('repoName', () => {
    it('accepts owner/name', () => {
        expect(repoName('octo/my-site.github.io')).toBe('octo/my-site.github.io')
        expect(repoName('octo/.github')).toBe('octo/.github')
    })

    it.each(['octo', 'octo/site/extra', 'octo/..', 'octo/.git', '../site', 'octo/si te', ''])('refuses %j', (site) => {
        expect(() => repoName(site)).toThrow(ToolError)
    })

    it('is checked before any request goes out', async () => {
        await expect(client.branchHead('octo/../../user', BASE_BRANCH)).rejects.toThrow(ToolError)
        expect(github.requests).toHaveLength(0)
    })
})

describe('createRepoClient', () => {
    it('needs a token', () => {
        expect(() => createRepoClient({ token: '', fetch: github.fetch })).toThrow(/token/)
    })

    it('sends the token as a bearer header only, never in a URL', async () => {
        await client.listRepos()
        await client.readFile(SITE, 'config/app.yaml', BASE_BRANCH)
        expect(github.requests.length).toBeGreaterThan(0)
        for (const request of github.requests) {
            expect(request.headers.Authorization).toBe(`Bearer ${github.token}`)
            expect(request.path).not.toContain(github.token)
        }
    })
})

describe('listRepos', () => {
    it('lists the repositories of every installation once, sorted', async () => {
        github.addRepo('acme/docs', {}, { installation: 2, private: true })
        github.installations.find(({ id }) => id === 2).repos.push(SITE)
        expect(await client.listRepos()).toEqual([
            { site: 'acme/docs', owner: 'acme', name: 'docs', defaultBranch: 'main', private: true },
            { site: SITE, owner: 'octo', name: 'site', defaultBranch: 'main', private: false },
        ])
    })

    it('sorts by code unit, the same in every locale: an uppercase owner first', async () => {
        github.addRepo('Zeta/site', {})
        github.addRepo('acme/docs', {})
        expect((await client.listRepos()).map(({ site }) => site)).toEqual(['Zeta/site', 'acme/docs', SITE])
    })

    it('follows the pages of a long listing', async () => {
        for (let i = 0; i < 100; i += 1) github.addRepo(`octo/extra-${String(i).padStart(3, '0')}`, {})
        const repos = await client.listRepos()
        expect(repos).toHaveLength(101)
        expect(github.requests.filter(({ path }) => path.startsWith('/user/installations/1/repositories'))).toHaveLength(2)
    })
})

describe('reading', () => {
    it('reads a file, a folder and a missing path at a ref', async () => {
        const file = await client.readFile(SITE, 'config/app.yaml', BASE_BRANCH)
        expect(file).toMatchObject({ type: 'file', size: FILES['config/app.yaml'].length })
        expect(file.content.toString('utf8')).toBe(FILES['config/app.yaml'])
        expect(await client.readFile(SITE, 'pages', BASE_BRANCH)).toEqual({ type: 'dir' })
        expect(await client.readFile(SITE, 'pages/missing.md', BASE_BRANCH)).toBeNull()
    })

    it('reads a file over 1 MB through the blob API', async () => {
        const large = 'x'.repeat(1024 * 1024 + 1)
        github.pushFile(SITE, BASE_BRANCH, 'assets/large.txt', large)
        const file = await client.readFile(SITE, 'assets/large.txt', BASE_BRANCH)
        expect(file.content.toString('utf8')).toBe(large)
        expect(github.requests.some(({ path }) => path.includes('/git/blobs/'))).toBe(true)
    })

    it('leaves a file over maxBytes undownloaded', async () => {
        github.pushFile(SITE, BASE_BRANCH, 'assets/large.txt', 'x'.repeat(1024 * 1024 + 1))
        const file = await client.readFile(SITE, 'assets/large.txt', BASE_BRANCH, { maxBytes: 1024 })
        expect(file).toMatchObject({ type: 'file', content: null, size: 1024 * 1024 + 1 })
        expect(github.requests.some(({ path }) => path.includes('/git/blobs/'))).toBe(false)
    })

    it('never reads through a symbolic link: one to a file and one to nothing are both a symlink', async () => {
        github.addRepo('octo/links', { 'secret.env': 'TOKEN=x', 'alias.txt': { symlink: 'secret.env' }, 'dangling.txt': { symlink: 'gone' } })
        expect(await client.readFile('octo/links', 'alias.txt', BASE_BRANCH)).toEqual({ type: 'symlink' })
        expect(await client.readFile('octo/links', 'dangling.txt', BASE_BRANCH)).toEqual({ type: 'symlink' })
        const { entries } = await client.readTree('octo/links', BASE_BRANCH)
        expect(entries.find(({ path }) => path === 'alias.txt').mode).toBe('120000')
    })

    it('counts the commits one ref has that another lacks', async () => {
        await client.ensureDraft(SITE)
        expect(await client.aheadBy(SITE, BASE_BRANCH, DRAFT_BRANCH)).toBe(0)
        github.pushFile(SITE, DRAFT_BRANCH, 'pages/a.md', 'a')
        github.pushFile(SITE, DRAFT_BRANCH, 'pages/b.md', 'b')
        github.pushFile(SITE, BASE_BRANCH, 'pages/c.md', 'c')
        expect(await client.aheadBy(SITE, BASE_BRANCH, DRAFT_BRANCH)).toBe(2)
    })

    it('refuses an escaping path before asking GitHub', async () => {
        await expect(client.readFile(SITE, '../other/secret', BASE_BRANCH)).rejects.toThrow(ToolError)
        expect(github.requests).toHaveLength(0)
    })

    it('lists the files and folders of a ref', async () => {
        const { entries, truncated } = await client.readTree(SITE, BASE_BRANCH)
        expect(truncated).toBe(false)
        expect(entries.map(({ path, type }) => `${type} ${path}`)).toEqual([
            'tree config',
            'blob config/app.yaml',
            'blob package.json',
            'tree pages',
            'blob pages/index.md',
        ])
        expect(entries.find(({ path }) => path === 'package.json').size).toBe(FILES['package.json'].length)
    })

    it('reads a branch head, null for a branch that does not exist', async () => {
        expect(await client.branchHead(SITE, BASE_BRANCH)).toBe(github.repos.get(SITE).refs.get('main'))
        expect(await client.branchHead(SITE, DRAFT_BRANCH)).toBeNull()
    })
})

describe('the draft branch', () => {
    it('is created from main once', async () => {
        const main = github.repos.get(SITE).refs.get('main')
        expect(await client.ensureDraft(SITE)).toEqual({ sha: main, created: true })
        expect(await client.ensureDraft(SITE)).toEqual({ sha: main, created: false })
        expect(github.repos.get(SITE).refs.get(DRAFT_BRANCH)).toBe(main)
    })

    it('needs a main branch to start from', async () => {
        github.repos.get(SITE).refs.delete('main')
        const error = await rejection(client.ensureDraft(SITE))
        expect(error).toBeInstanceOf(GitHubError)
        expect(error.message).toMatch(/no main branch/)
    })
})

describe('commitFile', () => {
    beforeEach(async () => {
        await client.ensureDraft(SITE)
    })

    it('writes a file in exactly one commit on the draft, with the given message', async () => {
        const before = github.repos.get(SITE).refs.get(DRAFT_BRANCH)
        const { sha } = await client.commitFile(SITE, { path: 'pages/about.md', content: '# About\n', message: 'Add the about page' })
        const commit = github.commit(SITE, DRAFT_BRANCH)
        expect(github.repos.get(SITE).refs.get(DRAFT_BRANCH)).toBe(sha)
        expect(commit).toMatchObject({ parents: [before], message: 'Add the about page' })
        expect(github.files(SITE, DRAFT_BRANCH)).toEqual({ ...FILES, 'pages/about.md': '# About\n' })
        expect(github.files(SITE, BASE_BRANCH)).toEqual(FILES)
        expect(github.requests.filter(({ method, path }) => method === 'POST' && path.endsWith('/git/commits'))).toHaveLength(1)
    })

    it('deletes a file in one commit', async () => {
        await client.commitFile(SITE, { path: 'pages/index.md', content: null, message: 'Remove the home page' })
        expect(github.files(SITE, DRAFT_BRANCH)).not.toHaveProperty('pages/index.md')
        expect(github.commit(SITE, DRAFT_BRANCH).message).toBe('Remove the home page')
    })

    it('keeps an executable file executable and writes new and regular files as regular files', async () => {
        github.addRepo('octo/tools', { 'bin/deploy.sh': { content: '#!/bin/sh\n', mode: '100755' }, 'README.md': '# Tools\n' })
        await client.ensureDraft('octo/tools')
        await client.commitFile('octo/tools', { path: 'bin/deploy.sh', content: '#!/bin/sh\necho hi\n', message: 'Say hi' })
        await client.commitFile('octo/tools', { path: 'README.md', content: '# Tools!\n', message: 'Shout' })
        await client.commitFile('octo/tools', { path: 'bin/new.sh', content: '#!/bin/sh\n', message: 'Add new' })
        expect(github.files('octo/tools', DRAFT_BRANCH)['bin/deploy.sh']).toBe('#!/bin/sh\necho hi\n')
        expect(github.mode('octo/tools', DRAFT_BRANCH, 'bin/deploy.sh')).toBe('100755')
        expect(github.mode('octo/tools', DRAFT_BRANCH, 'README.md')).toBe('100644')
        expect(github.mode('octo/tools', DRAFT_BRANCH, 'bin/new.sh')).toBe('100644')
    })

    it('refuses an empty message and an escaping path', async () => {
        github.requests.length = 0
        await expect(client.commitFile(SITE, { path: 'pages/a.md', content: 'a', message: ' ' })).rejects.toThrow(/commit message is empty/)
        await expect(client.commitFile(SITE, { path: 'pages/../../a.md', content: 'a', message: 'm' })).rejects.toThrow(ToolError)
        expect(github.requests).toHaveLength(0)
    })

    it('commits once more on the new head when the ref update loses a race', async () => {
        const draftRef = `/repos/${SITE}/git/refs/heads/${DRAFT_BRANCH}`
        let theirs
        interceptFirst(1, 'PATCH', draftRef, () => {
            theirs = github.pushFile(SITE, DRAFT_BRANCH, 'pages/theirs.md', 'theirs\n')
            return undefined // the fake now answers 422: not a fast-forward
        })
        await client.commitFile(SITE, { path: 'pages/mine.md', content: 'mine\n', message: 'Add mine' })
        expect(github.commit(SITE, DRAFT_BRANCH)).toMatchObject({ parents: [theirs], message: 'Add mine' })
        expect(github.files(SITE, DRAFT_BRANCH)).toMatchObject({ 'pages/theirs.md': 'theirs\n', 'pages/mine.md': 'mine\n' })
        expect(github.requests.filter(({ method, path }) => method === 'PATCH' && path === draftRef)).toHaveLength(2)
    })

    it('reports a second lost race, without the token', async () => {
        const draftRef = `/repos/${SITE}/git/refs/heads/${DRAFT_BRANCH}`
        interceptFirst(2, 'PATCH', draftRef, () => Response.json({ message: 'Update is not a fast forward' }, { status: 422 }))
        const before = github.repos.get(SITE).refs.get(DRAFT_BRANCH)
        const error = await rejection(client.commitFile(SITE, { path: 'pages/mine.md', content: 'mine\n', message: 'Add mine' }))
        expect(error).toBeInstanceOf(GitHubError)
        expect(error).toMatchObject({ code: 'conflict', status: 422 })
        expect(error.message).toMatch(/changed twice while committing pages\/mine\.md/)
        expect(error.message).not.toContain(github.token)
        expect(github.repos.get(SITE).refs.get(DRAFT_BRANCH)).toBe(before)
        expect(github.requests.filter(({ method, path }) => method === 'PATCH' && path === draftRef)).toHaveLength(2)
    })
})

describe('mergeDraft', () => {
    it('fast-forwards main to the draft and deletes the draft', async () => {
        await client.ensureDraft(SITE)
        await client.commitFile(SITE, { path: 'pages/a.md', content: 'a\n', message: 'Add a' })
        await client.commitFile(SITE, { path: 'pages/b.md', content: 'b\n', message: 'Add b' })
        const head = github.repos.get(SITE).refs.get(DRAFT_BRANCH)
        expect(await client.mergeDraft(SITE, 'Publish')).toEqual({ sha: head, fastForward: true, pushed: true })
        expect(github.repos.get(SITE).refs.get('main')).toBe(head)
        expect(github.repos.get(SITE).refs.has(DRAFT_BRANCH)).toBe(false)
        expect(github.requests.filter(({ method, path }) => method === 'PATCH' && path.endsWith('/heads/main'))).toHaveLength(1)
    })

    it('merges with a commit when main moved in the meantime', async () => {
        await client.ensureDraft(SITE)
        await client.commitFile(SITE, { path: 'pages/a.md', content: 'a\n', message: 'Add a' })
        github.pushFile(SITE, 'main', 'README.md', 'readme\n')
        const result = await client.mergeDraft(SITE, 'Publish the draft')
        expect(result).toMatchObject({ fastForward: false, pushed: true })
        expect(github.repos.get(SITE).refs.get('main')).toBe(result.sha)
        expect(github.commit(SITE, 'main').message).toBe('Publish the draft')
        expect(github.repos.get(SITE).refs.has(DRAFT_BRANCH)).toBe(false)
    })

    it('reports a conflict and keeps the draft', async () => {
        await client.ensureDraft(SITE)
        await client.commitFile(SITE, { path: 'pages/a.md', content: 'a\n', message: 'Add a' })
        github.pushFile(SITE, 'main', 'pages/a.md', 'other\n')
        github.mergeConflict = true
        const error = await rejection(client.mergeDraft(SITE, 'Publish'))
        expect(error).toMatchObject({ code: 'merge_conflict', status: 409 })
        expect(github.repos.get(SITE).refs.has(DRAFT_BRANCH)).toBe(true)
    })

    it('pushes nothing when main already is the draft, as after a racing publish', async () => {
        await client.ensureDraft(SITE)
        await client.commitFile(SITE, { path: 'pages/a.md', content: 'a\n', message: 'Add a' })
        const head = github.repos.get(SITE).refs.get(DRAFT_BRANCH)
        github.repos.get(SITE).refs.set('main', head)
        github.requests.length = 0
        expect(await client.mergeDraft(SITE, 'Publish')).toEqual({ sha: head, fastForward: false, pushed: false })
        expect(github.requests.filter(({ method, path }) => method === 'PATCH' || path.endsWith('/merges'))).toEqual([])
        expect(github.repos.get(SITE).refs.has(DRAFT_BRANCH)).toBe(false)
    })

    it('reports no push when the merge API finds nothing to merge (204)', async () => {
        await client.ensureDraft(SITE)
        await client.commitFile(SITE, { path: 'pages/a.md', content: 'a\n', message: 'Add a' })
        const draft = github.repos.get(SITE).refs.get(DRAFT_BRANCH)
        // A racing publish merged the draft between this call's read of main and its fast-forward.
        let merged
        interceptFirst(1, 'PATCH', `/repos/${SITE}/git/refs/heads/main`, () => {
            const repo = github.repos.get(SITE)
            merged = 'f'.repeat(40)
            repo.commits.set(merged, { tree: repo.commits.get(draft).tree, parents: [repo.refs.get('main'), draft], message: 'Their publish' })
            repo.refs.set('main', merged)
            return undefined // the fake now answers 422: not a fast-forward, and the merge API 204
        })
        expect(await client.mergeDraft(SITE, 'Publish')).toEqual({ sha: merged, fastForward: false, pushed: false })
        expect(github.commit(SITE, 'main').message).toBe('Their publish')
        expect(github.repos.get(SITE).refs.has(DRAFT_BRANCH)).toBe(false)
    })

    it('returns null when there is no draft', async () => {
        expect(await client.mergeDraft(SITE, 'Publish')).toBeNull()
    })
})

describe('commitFiles', () => {
    /** A JPEG's first bytes: not UTF-8. */
    const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01])
    /** Valid UTF-8 by its bytes, but with a NUL: not text. */
    const NUL = Buffer.from([0x61, 0x00, 0x62])
    const SET = [
        { path: 'package.json', content: '{"name":"new-site"}\n' },
        { path: 'pages/index.md', content: Buffer.from('---\nlayout: pages/default.pug\n---\n\n# Grüße ✓\n') },
        { path: 'config/windows.yaml', content: Buffer.from('﻿name: Site\r\n') },
        { path: 'assets/images/photo.jpg', content: JPEG },
        { path: 'assets/data.bin', content: NUL },
        { path: 'assets/.gitkeep', content: Buffer.alloc(0) },
    ]
    const posts = (suffix) => github.requests.filter(({ method, path }) => method === 'POST' && path.endsWith(suffix))

    it('commits text and binary files byte for byte in one commit on the branch head', async () => {
        const before = github.repos.get(SITE).refs.get(BASE_BRANCH)
        const { sha } = await client.commitFiles(SITE, BASE_BRANCH, SET, 'Add the site')
        expect(github.repos.get(SITE).refs.get(BASE_BRANCH)).toBe(sha)
        expect(github.commit(SITE, BASE_BRANCH)).toMatchObject({ parents: [before], message: 'Add the site' })
        for (const { path, content } of SET) {
            expect(github.bytes(SITE, BASE_BRANCH, path).equals(Buffer.from(content)), path).toBe(true)
            expect(github.mode(SITE, BASE_BRANCH, path)).toBe('100644')
        }
        expect(posts('/git/commits')).toHaveLength(1)
    })

    it('leaves nothing of the earlier tree: no base_tree, one tree request', async () => {
        await client.commitFiles(SITE, BASE_BRANCH, SET, 'Add the site')
        expect(Object.keys(github.files(SITE, BASE_BRANCH)).sort()).toEqual(SET.map(({ path }) => path).sort())
        const [tree] = posts('/git/trees')
        expect(posts('/git/trees')).toHaveLength(1)
        expect(tree.body).not.toHaveProperty('base_tree')
    })

    it('sends text inline and everything else as a blob, never a picture as text', async () => {
        await client.commitFiles(SITE, BASE_BRANCH, SET, 'Add the site')
        const entries = Object.fromEntries(posts('/git/trees')[0].body.tree.map((entry) => [entry.path, entry]))
        for (const path of ['package.json', 'pages/index.md', 'config/windows.yaml']) {
            expect(entries[path], path).toHaveProperty('content')
            expect(entries[path], path).not.toHaveProperty('sha')
        }
        for (const path of ['assets/images/photo.jpg', 'assets/data.bin', 'assets/.gitkeep']) {
            expect(entries[path], path).toHaveProperty('sha')
            expect(entries[path], path).not.toHaveProperty('content')
        }
        expect(posts('/git/blobs').map(({ body }) => body)).toEqual([
            { content: JPEG.toString('base64'), encoding: 'base64' },
            { content: NUL.toString('base64'), encoding: 'base64' },
            { content: '', encoding: 'base64' },
        ])
    })

    it('rejects when the branch moved, without forcing and without the token', async () => {
        const ref = `/repos/${SITE}/git/refs/heads/${BASE_BRANCH}`
        let theirs
        interceptFirst(1, 'PATCH', ref, () => {
            theirs = github.pushFile(SITE, BASE_BRANCH, 'pages/theirs.md', 'theirs\n')
            return undefined // the fake now answers 422: not a fast-forward
        })
        const error = await rejection(client.commitFiles(SITE, BASE_BRANCH, SET, 'Add the site'))
        expect(error).toBeInstanceOf(GitHubError)
        expect(error).toMatchObject({ code: 'conflict', status: 422 })
        expect(error.message).toBe(`The branch main of ${SITE} changed while committing 6 files. ` +
            'Nothing was overwritten.')
        expect(error.message).not.toContain(github.token)
        expect(github.repos.get(SITE).refs.get(BASE_BRANCH)).toBe(theirs)
        const moves = github.requests.filter(({ method, path }) => method === 'PATCH' && path === ref)
        expect(moves.map(({ body }) => body.force)).toEqual([false])
    })

    it('reports a branch that does not exist', async () => {
        const error = await rejection(client.commitFiles(SITE, 'trunk', SET, 'Add the site'))
        expect(error).toBeInstanceOf(GitHubError)
        expect(error).toMatchObject({ status: 404 })
        expect(error.message).toBe(`The branch trunk of ${SITE} does not exist.`)
        expect(posts('/git/blobs')).toHaveLength(0)
    })

    it.each([
        ['a path with ..', [{ path: 'pages/../../x.md', content: 'x' }], 'm', /"\." or "\.\." segments/],
        ['a later path with ..', [...SET, { path: '../x.md', content: 'x' }], 'm', /"\." or "\.\." segments/],
        ['an absolute path', [{ path: '/etc/passwd', content: 'x' }], 'm', /is absolute/],
        ['a path twice', [...SET, { path: 'package.json', content: '{}' }], 'm', /"package\.json" is in the files to commit twice/],
        ['no files', [], 'm', /no files to commit/],
        ['an empty message', SET, ' ', /commit message is empty/],
    ])('refuses %s before any request', async (_, files, message, expected) => {
        github.requests.length = 0
        const error = await rejection(client.commitFiles(SITE, BASE_BRANCH, files, message))
        expect(error).toBeInstanceOf(ToolError)
        expect(error.message).toMatch(expected)
        expect(github.requests).toHaveLength(0)
    })

    it('refuses a repository name that is none before any request', async () => {
        github.requests.length = 0
        await expect(client.commitFiles('octo/../x', BASE_BRANCH, SET, 'm')).rejects.toThrow(ToolError)
        expect(github.requests).toHaveLength(0)
    })
})

describe('commitChanges', () => {
    /** Not UTF-8, so it cannot travel as text. */
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff])
    const CHANGES = [
        { path: 'package.json', content: '{"dependencies":{"@nera-static/plugin-tags":"^4.0.0"}}\n' },
        { path: 'config/tags.yaml', content: Buffer.from('label: Schlagwörter ✓\r\n') },
        { path: 'assets/tag.png', content: PNG },
    ]
    const REF = `/repos/${SITE}/git/refs/heads/${DRAFT_BRANCH}`
    const posts = (suffix) => github.requests.filter(({ method, path }) => method === 'POST' && path.endsWith(suffix))
    const draftHead = () => github.repos.get(SITE).refs.get(DRAFT_BRANCH)
    let base

    beforeEach(async () => {
        base = (await client.ensureDraft(SITE)).sha
        github.requests.length = 0
    })

    it('adds and replaces the files in one commit on the base and keeps every other file', async () => {
        const { sha } = await client.commitChanges(SITE, DRAFT_BRANCH, base, CHANGES, 'Add tags')
        expect(draftHead()).toBe(sha)
        expect(github.commit(SITE, DRAFT_BRANCH)).toMatchObject({ parents: [base], message: 'Add tags' })
        expect(posts('/git/commits')).toHaveLength(1)
        expect(Object.keys(github.files(SITE, DRAFT_BRANCH)).sort()).toEqual([...Object.keys(FILES), 'config/tags.yaml', 'assets/tag.png'].sort())
        for (const { path, content } of CHANGES) {
            expect(github.bytes(SITE, DRAFT_BRANCH, path).equals(Buffer.from(content)), path).toBe(true)
        }
        for (const path of ['config/app.yaml', 'pages/index.md']) {
            expect(github.files(SITE, DRAFT_BRANCH)[path]).toBe(FILES[path])
        }
        expect(github.files(SITE, BASE_BRANCH)).toEqual(FILES)
    })

    it('keeps an executable file executable, sent as text or as a blob, and writes the others as regular files', async () => {
        github.addRepo('octo/tools', {
            'run.sh': { content: '#!/bin/sh\n', mode: '100755' },
            'run.bin': { content: 'old', mode: '100755' },
            'a.txt': 'a\n',
        })
        const { sha } = await client.ensureDraft('octo/tools')
        const files = [
            { path: 'run.sh', content: '#!/bin/sh\necho\n' },
            { path: 'run.bin', content: PNG },
            { path: 'a.txt', content: 'b\n' },
            { path: 'new.txt', content: 'c\n' },
        ]
        await client.commitChanges('octo/tools', DRAFT_BRANCH, sha, files, 'Change')
        expect(files.map(({ path }) => github.mode('octo/tools', DRAFT_BRANCH, path))).toEqual(['100755', '100755', '100644', '100644'])
    })

    it('rejects when the branch moves while committing, without forcing or a second try', async () => {
        let theirs
        // Right after the head was checked, so a head read again later would be theirs.
        interceptFirst(1, 'GET', `/repos/${SITE}/git/trees/${base}?recursive=1`, () => {
            theirs = github.pushFile(SITE, DRAFT_BRANCH, 'pages/theirs.md', 'theirs\n')
            return undefined // the fake answers the PATCH with 422: not a fast-forward
        })
        const error = await rejection(client.commitChanges(SITE, DRAFT_BRANCH, base, CHANGES, 'Add tags'))
        expect(error).toBeInstanceOf(GitHubError)
        expect(error).toMatchObject({ code: 'conflict', status: 422 })
        expect(error.message).toBe(`The branch nera-draft of ${SITE} changed in the meantime. ` +
            'Nothing was committed to it.')
        expect(draftHead()).toBe(theirs)
        // Built on the base alone, although the branch has a newer head by now.
        expect(posts('/git/commits').map(({ body }) => body.parents)).toEqual([[base]])
        expect(posts('/git/trees').map(({ body }) => body.base_tree)).toEqual([github.commit(SITE, base).tree])
        const moves = github.requests.filter(({ method, path }) => method === 'PATCH' && path === REF)
        expect(moves.map(({ body }) => body.force)).toEqual([false])
    })

    it.each([
        ['moved on', () => github.pushFile(SITE, DRAFT_BRANCH, 'pages/theirs.md', 'theirs\n')],
        ['was set back to an older commit', () => {
            const older = base
            base = github.pushFile(SITE, DRAFT_BRANCH, 'pages/dropped.md', 'dropped\n')
            github.repos.get(SITE).refs.set(DRAFT_BRANCH, older)
        }],
        ['is gone', () => github.repos.get(SITE).refs.delete(DRAFT_BRANCH)],
    ])('rejects before writing anything when the branch %s since the base was read', async (_, change) => {
        change()
        const before = draftHead()
        const error = await rejection(client.commitChanges(SITE, DRAFT_BRANCH, base, CHANGES, 'Add tags'))
        expect(error).toBeInstanceOf(GitHubError)
        expect(error).toMatchObject({ code: 'conflict' })
        expect(draftHead()).toBe(before)
        expect(github.requests.every(({ method }) => method === 'GET')).toBe(true)
    })

    it.each([
        ['a later path with ..', SITE, [...CHANGES, { path: '../x.md', content: 'x' }], 'm', /"\." or "\.\." segments/],
        ['an absolute path', SITE, [{ path: '/etc/passwd', content: 'x' }], 'm', /is absolute/],
        ['a path twice', SITE, [...CHANGES, { path: 'package.json', content: '{}' }], 'm', /"package\.json" is in the files to commit twice/],
        ['no files', SITE, [], 'm', /no files to commit/],
        ['an empty message', SITE, CHANGES, ' ', /commit message is empty/],
        ['a repository name that is none', 'octo/../x', CHANGES, 'm', /not a GitHub repository name/],
    ])('refuses %s before any request', async (_, repo, files, message, expected) => {
        const error = await rejection(client.commitChanges(repo, DRAFT_BRANCH, base, files, message))
        expect(error).toBeInstanceOf(ToolError)
        expect(error.message).toMatch(expected)
        expect(github.requests).toHaveLength(0)
    })
})

describe('renameBranch', () => {
    it('renames a branch, and the default branch stays the default', async () => {
        github.addRepo('octo/old', { 'README.md': '# Old\n' }, { defaultBranch: 'master' })
        const head = await client.branchHead('octo/old', 'master')
        await client.renameBranch('octo/old', 'master', BASE_BRANCH)
        expect(await client.branchHead('octo/old', BASE_BRANCH)).toBe(head)
        expect(await client.branchHead('octo/old', 'master')).toBeNull()
        expect((await client.listRepos()).find(({ site }) => site === 'octo/old').defaultBranch).toBe(BASE_BRANCH)
        expect(github.requests.find(({ method }) => method === 'POST')).toMatchObject({ path: '/repos/octo/old/branches/master/rename', body: { new_name: 'main' } })
    })

    it('rejects with GitHub\'s status for a missing branch and a taken name', async () => {
        expect(await rejection(client.renameBranch(SITE, 'trunk', 'other'))).toMatchObject({ name: 'GitHubError', status: 404 })
        await client.ensureDraft(SITE)
        const taken = await rejection(client.renameBranch(SITE, DRAFT_BRANCH, BASE_BRANCH))
        expect(taken).toMatchObject({ name: 'GitHubError', status: 422 })
        expect(taken.message).toMatch(/A branch named 'main' already exists/)
    })
})

describe('api', () => {
    it('resolves GitHub\'s parsed JSON for get, post and put, null for an empty answer', async () => {
        const created = await client.api.post('/user/repos', { name: 'new-site', private: false, auto_init: true })
        expect(created).toMatchObject({ full_name: 'octo/new-site', default_branch: 'main', private: false })
        expect(await client.api.post('/repos/octo/new-site/pages', { build_type: 'legacy' })).toMatchObject({ html_url: 'https://octo.github.io/new-site/' })
        expect(await client.api.put('/repos/octo/new-site/pages', { build_type: 'workflow' })).toBeNull()
        expect(await client.api.get('/repos/octo/new-site/pages')).toMatchObject({ build_type: 'workflow' })
        expect(github.requests.every(({ headers }) => headers.Authorization === `Bearer ${github.token}`)).toBe(true)
    })

    it('rejects with GitHub\'s status and reasons, and without the token', async () => {
        const missing = await rejection(client.api.get(`/repos/${SITE}/pages`))
        expect(missing).toBeInstanceOf(GitHubError)
        expect(missing).toMatchObject({ status: 404, message: `GitHub refused GET /repos/${SITE}/pages: Not Found` })

        github.intercept = async () => Response.json({
            message: `Validation Failed for ${github.token}`,
            errors: [{ message: `name ${github.token} already exists on this account` }, `plain ${github.token}`, { code: 'custom' }],
        }, { status: 422 })
        const refused = await rejection(client.api.post('/user/repos', { name: 'site' }))
        expect(refused).toMatchObject({ status: 422 })
        expect(refused.message).toBe('GitHub refused POST /user/repos: Validation Failed for [token] (name [token] already exists on this account) (plain [token])')
    })

    it('rejects without the token when GitHub cannot be reached', async () => {
        const failing = createRepoClient({
            token: github.token,
            apiUrl: API,
            fetch: async () => { throw new TypeError(`connect failed for ${github.token}`) },
        })
        const error = await rejection(failing.api.put('/repos/octo/site/pages', { build_type: 'workflow' }))
        expect(error).toBeInstanceOf(GitHubError)
        expect(error.message).toBe('Cannot reach GitHub: connect failed for [token]')
    })

    it.each(['//evil.example/user/repos', '/\\evil.example/user/repos', 'https://evil.example/user/repos'])('refuses the path %j, which leads to another server, before any request', async (path) => {
        github.requests.length = 0
        const error = await rejection(client.api.post(path, { name: 'site' }))
        expect(error).toBeInstanceOf(GitHubError)
        expect(error.message).toMatch(/leaves the GitHub API/)
        expect(github.requests).toHaveLength(0)
    })

    describe('as the client of the CLI\'s GitHub functions', () => {
        const quiet = () => {}

        it('createRepository creates the repository, which joins the installation with a first commit', async () => {
            const repository = await createRepository({ client: client.api, name: 'new-site', log: quiet })
            expect(repository).toMatchObject({ repository: 'octo/new-site', owner: 'octo', name: 'new-site', private: false, defaultBranch: 'main', created: true })
            expect((await client.listRepos()).map(({ site }) => site)).toContain('octo/new-site')
            expect(github.files('octo/new-site', BASE_BRANCH)).toEqual({ 'README.md': '# new-site\n' })
        })

        it('createRepository reports the account\'s other default branch', async () => {
            github.defaultBranch = 'trunk'
            expect(await createRepository({ client: client.api, name: 'new-site', log: quiet })).toMatchObject({ defaultBranch: 'trunk' })
        })

        it('createRepository tells a taken name by GitHub\'s reason', async () => {
            const error = await rejection(createRepository({ client: client.api, name: 'site', log: quiet }))
            expect(error).toMatchObject({ code: 'name_taken' })
            expect(error.message).not.toContain(github.token)
        })

        it('createRepository tells a refusal of the App', async () => {
            github.intercept = async () => Response.json({ message: 'Resource not accessible by integration' }, { status: 403 })
            expect(await rejection(createRepository({ client: client.api, name: 'new-site', log: quiet }))).toMatchObject({ code: 'not_permitted' })
        })

        it('enablePages switches Pages on for the workflow and resolves the address', async () => {
            const repository = await createRepository({ client: client.api, name: 'new-site', log: quiet })
            expect(await enablePages({ client: client.api, repository, log: quiet })).toEqual({ htmlUrl: 'https://octo.github.io/new-site/', basePath: '/new-site', buildType: 'workflow' })
            expect(github.repos.get('octo/new-site').pagesBuildType).toBe('workflow')
            expect(await client.pagesUrl('octo/new-site')).toBe('https://octo.github.io/new-site/')
        })

        it('enablePages tells the plan refusal of a private repository', async () => {
            const repository = await createRepository({ client: client.api, name: 'new-site', private: true, log: quiet })
            expect(await rejection(enablePages({ client: client.api, repository, log: quiet }))).toMatchObject({ code: 'pages_private_plan' })
        })
    })
})

describe('downloadTarball', () => {
    it('downloads the bytes', async () => {
        const tarball = await client.downloadTarball(SITE, BASE_BRANCH)
        expect(tarball.equals(github.repos.get(SITE).tarball)).toBe(true)
    })

    it('refuses a tarball over the cap by its length', async () => {
        const error = await rejection(client.downloadTarball(SITE, BASE_BRANCH, { maxBytes: 4 }))
        expect(error).toMatchObject({ code: 'too_large' })
    })

    it('refuses a tarball over the cap while streaming, when no length is sent', async () => {
        github.intercept = async (request) => request.path.includes('/tarball/')
            ? new Response(new ReadableStream({
                start(controller) {
                    controller.enqueue(new Uint8Array(3))
                    controller.enqueue(new Uint8Array(3))
                    controller.close()
                },
            }))
            : undefined
        const error = await rejection(client.downloadTarball(SITE, BASE_BRANCH, { maxBytes: 4 }))
        expect(error).toMatchObject({ code: 'too_large' })
    })
})

describe('errors never carry the token', () => {
    it('when fetch itself fails', async () => {
        const failing = createRepoClient({
            token: github.token,
            apiUrl: API,
            fetch: async () => { throw new TypeError(`connect failed for ${github.token}`) },
        })
        const error = await rejection(failing.listRepos())
        expect(error).toBeInstanceOf(GitHubError)
        expect(error.message).toBe('Cannot reach GitHub: connect failed for [token]')
        expect(error.cause).toBeUndefined()
    })

    it('when GitHub refuses the token', async () => {
        const stale = createRepoClient({ token: 'ghu_stale_token', fetch: github.fetch, apiUrl: API })
        const error = await rejection(stale.listRepos())
        expect(error).toMatchObject({ status: 401 })
        expect(error.message).toBe('GitHub refused GET /user/installations: Bad credentials')
    })

    it('when GitHub echoes it in a message', async () => {
        github.intercept = async () => Response.json({ message: `token ${github.token} is suspended` }, { status: 403 })
        const error = await rejection(client.readTree(SITE, BASE_BRANCH))
        expect(error.message).toBe(`GitHub refused GET /repos/${SITE}/git/trees/main: token [token] is suspended`)
    })
})
