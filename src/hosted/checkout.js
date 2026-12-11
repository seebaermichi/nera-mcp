// The temporary checkout of the hosted `validate` (L7b). The
// hosted server builds nothing and runs no npm: it downloads a site's tarball
// from GitHub, unpacks it with the system `tar` into a fresh folder, deletes
// every symbolic link (and anything else that is not a plain file or folder),
// downloads the one theme package `config/app.yaml` names from the npm
// registry (nothing else: the validator needs node_modules only to find the
// theme), hands the folder to the caller and removes it again, whatever
// happened. Each user runs one checkout at a time. No code of the site or the
// theme runs: nothing is installed, and the validator reads files, it imports
// none.
//
// The checkout resolves no path of the site. A `folders.<key>`, a local
// `theme:`, a page's `layout:` or a Pug include/extends that leaves the
// checkout is the validator's to report (`path-outside-root`, since the caller
// names the checkout as its `root`). Two guards stay here, because the
// validator trusts a theme package wherever Node finds it, which is right on a
// developer's machine and wrong on this server: the theme's name is checked
// before anything is downloaded or looked up (`themeToDownload`), and the
// theme package must lie inside the checkout (`refuseForeignTheme`).
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { gunzip as gunzipCallback } from 'node:zlib'
import { defaultSettings, resolveSiteModel } from '@nera-static/core'
import { isInsideReal } from '@nera-static/plugin-utils/files'
import { themePackage } from '@nera-static/plugin-utils/packages'
import { isPlainObject } from '@nera-static/plugin-utils/values'
import semver from 'semver'
import yaml from 'yaml'
import { ToolError } from '../results.js'
import { createRunner } from '../runner.js'
import { failureText } from '../tools/cli.js'
import { readLimited } from './repo.js'

const gunzip = promisify(gunzipCallback)

/** The default cap on each unpacked archive; the site's download has its own (`downloadTarball`). */
export const MAX_UNPACKED_BYTES = 200 * 1024 * 1024
/** The default cap on the theme package's download. */
export const MAX_THEME_BYTES = 20 * 1024 * 1024
/** The cap on the theme's registry metadata (a theme's is a few kilobytes). */
const MAX_PACKUMENT_BYTES = 5 * 1024 * 1024
/** A theme package as `theme:` names it: a bare name (`blog`) or an npm package (`@scope/name`). */
const THEME_PACKAGE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/
/** The lockfiles that may pin the theme's version. */
const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json']
/** The only host the checkout downloads a package from. */
export const NPM_REGISTRY = 'https://registry.npmjs.org/'
/** The package.json fields that name the site's theme package, in the order they are searched. */
const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies']

/**
 * The environment of every child of a checkout: the PATH of this process (to
 * find `tar`), nothing else — no token, no `NERA_MCP_*` setting reaches tar.
 *
 * @param {Record<string, string|undefined>} [env]
 * @returns {Record<string, string>}
 */
export function checkoutEnv(env = process.env) {
    const stripped = { NO_COLOR: '1' }
    if (env.PATH !== undefined) stripped.PATH = env.PATH
    return stripped
}

/**
 * Deletes, below `dir`, every entry that is neither a plain file nor a folder:
 * symbolic links first of all (one could point the validator at a file of the
 * server), but also FIFOs, sockets and devices.
 *
 * @param {string} dir
 * @returns {Promise<number>} how many entries were deleted
 */
export async function removeLinks(dir) {
    let removed = 0
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
            removed += await removeLinks(full)
        } else if (!entry.isFile()) {
            await fs.rm(full, { force: true })
            removed += 1
        }
    }
    return removed
}

/**
 * The theme package the checkout has to download: the one `theme:` in
 * `config/app.yaml` names. None for a site without a theme and for a local
 * theme (a spec starting with `.`), which the validator checks, also when it
 * leaves the checkout. An app.yaml that does not parse is left to the
 * validator too, which reports it. Any other spec must be a package name: it
 * goes into a registry URL, a folder name below node_modules and Node's
 * module lookup, so a name with `..` or an absolute path is refused here,
 * before any of them sees it.
 *
 * @param {string} dir the checkout
 * @returns {Promise<string|null>} the theme's npm package, or null
 * @throws {ToolError} for a spec that is neither local nor a package name
 */
export async function themeToDownload(dir) {
    let appConfig
    try {
        const text = await fs.readFile(path.join(dir, defaultSettings.folders.config, 'app.yaml'), 'utf8')
        appConfig = yaml.parse(text)
    } catch {
        return null
    }
    if (!isPlainObject(appConfig)) return null
    const theme = appConfig.theme
    if (theme === undefined || theme === null || theme === '') return null
    const spec = String(theme)
    if (spec.startsWith('.')) return null
    // THEME_PACKAGE refuses an unscoped `a/b`, which themePackage would keep
    if (THEME_PACKAGE.test(spec)) return themePackage(spec)
    throw new ToolError(`theme in config/app.yaml ("${spec}") is neither a theme package (e.g. blog or ` +
        '@nera-static/theme-blog) nor a folder of the repository (e.g. ./themes/mine).')
}

/**
 * Refuses a theme package that Node finds outside the checkout, e.g. in a
 * node_modules folder above it: the site depends on no such package, so
 * nothing was downloaded, and the lookup walked up into the server's own
 * folders. The validator would read it as a trusted second root.
 *
 * Asked of core for every checkout, not only after a download, so the guard
 * holds for whatever spec core reads (`NERA_THEME` in the server's
 * environment comes before `theme:`).
 *
 * @param {string} dir the checkout, after the theme's download if there was one
 * @throws {ToolError}
 */
export function refuseForeignTheme(dir) {
    const { theme } = resolveSiteModel({ cwd: dir, root: dir })
    if (theme?.package && !isInsideReal(dir, theme.root)) {
        throw new ToolError('The theme in config/app.yaml resolves to a folder outside the repository. The hosted validate reads only the themes the site installs itself; add the theme to the dependencies in package.json.')
    }
}

/** Reads a JSON file of the checkout; a file that does not parse is a tool error. */
async function readJson(dir, name) {
    const text = await fs.readFile(path.join(dir, name), 'utf8')
    try {
        return JSON.parse(text)
    } catch {
        throw new ToolError(`${name} is not valid JSON, so the hosted validate cannot find the version of the site's ` +
            `theme. Fix ${name} and call validate again.`)
    }
}

/**
 * Which version of the theme package `name` the site installs: the one its
 * lockfile pins (`packages["node_modules/<name>"]`, which must come from
 * `NPM_REGISTRY`), else the range or tag its package.json names. A site that
 * depends on no such package gets none: the validator then reports the theme
 * as not installed, as the build would fail on it.
 *
 * @param {string} dir the checkout
 * @param {string} name the theme's npm package
 * @returns {Promise<{ version: string } | { spec: string } | null>}
 * @throws {ToolError} for a pin outside the registry or a spec that is no range or tag
 */
export async function themeRequest(dir, name) {
    const files = await fs.readdir(dir)
    for (const lockfile of LOCKFILES.filter((file) => files.includes(file))) {
        const entry = (await readJson(dir, lockfile))?.packages?.[`node_modules/${name}`]
        if (!isPlainObject(entry)) continue
        if (!String(entry.resolved ?? '').startsWith(NPM_REGISTRY)) {
            throw new ToolError(`The theme ${name} in ${lockfile} comes from "${entry.resolved ?? 'nowhere'}", not from the npm registry. The hosted validate downloads themes from ${NPM_REGISTRY} only; install the theme from npm (npm install ${name}) and commit ${lockfile}.`)
        }
        if (!semver.valid(entry.version)) {
            throw new ToolError(`The theme ${name} in ${lockfile} has the version "${entry.version}", which is none. ` +
                `Regenerate ${lockfile} with npm install and call validate again.`)
        }
        return { version: entry.version }
    }
    if (!files.includes('package.json')) return null
    const manifest = await readJson(dir, 'package.json')
    for (const field of DEPENDENCY_FIELDS) {
        const spec = manifest?.[field]?.[name]
        if (spec === undefined) continue
        if (typeof spec !== 'string' || (!semver.validRange(spec) && !/^[\w.-]+$/.test(spec))) {
            throw new ToolError(`The theme ${name} in package.json (${field}) is "${spec}", which is not a version ` +
                `range or tag of the npm registry. The hosted validate downloads themes from ${NPM_REGISTRY} only: ` +
                'give a range such as ^1.2.0, or validate this site locally with nera validate.')
        }
        return { spec }
    }
    return null
}

/**
 * The version a registry `packument` has for `request`: the pinned version,
 * the highest version in the range, or the version of the dist-tag.
 *
 * @returns {string|null}
 */
function pickVersion(packument, request) {
    const versions = Object.keys(packument?.versions ?? {})
    if ('version' in request) return versions.includes(request.version) ? request.version : null
    // npm reads a spec as a range when it is one, else as a dist-tag
    const range = semver.validRange(request.spec)
    if (range) return semver.maxSatisfying(versions, range)
    const tagged = packument?.['dist-tags']?.[request.spec]
    return typeof tagged === 'string' && versions.includes(tagged) ? tagged : null
}

/**
 * Creates the checkouts of one server process. The hosted server is built per
 * request, so the instance that keeps "one checkout per user" must outlive it:
 * `createHostedServer` uses `sharedCheckouts` unless a test passes its own.
 *
 * @param {object} [options]
 * @param {ReturnType<typeof createRunner>} [options.runner] runs `tar` (injected so tests stay offline)
 * @param {typeof fetch} [options.fetch] downloads the theme package from the npm registry (injected so tests stay offline)
 * @param {string} [options.tmpdir] where checkouts are made
 * @param {number} [options.maxTarballBytes] the cap on the site's download (`downloadTarball`'s default when absent)
 * @param {number} [options.maxThemeBytes] the cap on the theme package's download
 * @param {number} [options.maxUnpackedBytes] the cap on each unpacked archive
 */
export function createCheckouts({
    runner = createRunner(),
    fetch = globalThis.fetch,
    tmpdir = os.tmpdir(),
    maxTarballBytes,
    maxThemeBytes = MAX_THEME_BYTES,
    maxUnpackedBytes = MAX_UNPACKED_BYTES,
} = {}) {
    /** The users with a checkout in progress. */
    const busy = new Set()

    /** Unpacks the gzipped `tarball` into `target`, without its top folder (GitHub's `owner-name-sha/`, npm's `package/`). */
    async function unpack(tarball, dir, target, what, signal) {
        let tar
        try {
            tar = await gunzip(tarball, { maxOutputLength: maxUnpackedBytes })
        } catch (error) {
            if (error.code === 'ERR_BUFFER_TOO_LARGE') {
                throw new ToolError(`${what} unpacks to more than the ${maxUnpackedBytes} bytes a checkout may have, ` +
                    'so the hosted validate cannot check it.')
            }
            throw new ToolError(`${what} came as no readable archive (${error.message}). Try validate again.`)
        }
        const archive = path.join(dir, 'archive.tar')
        await fs.writeFile(archive, tar)
        const result = await runner('tar', ['-xf', archive, '-C', target, '--strip-components=1'], { cwd: dir, signal, env: checkoutEnv() })
        if (result.code !== 0) throw new ToolError(`Unpacking ${what} failed: ${failureText(result)}`)
        await fs.rm(archive)
    }

    /**
     * GETs `url` from the npm registry, never following a redirect to another
     * host, and returns at most `maxBytes` of its body; null for a 404.
     */
    async function fromRegistry(url, { maxBytes, accept, what, signal }) {
        let response
        try {
            response = await fetch(url, { headers: { accept }, redirect: 'error', signal })
        } catch (error) {
            throw new ToolError(`Downloading ${what} from the npm registry failed (${error.message}). ` +
                'Try validate again.')
        }
        if (response.status === 404) return null
        if (!response.ok) throw new ToolError(`The npm registry answered ${response.status} for ${what}. ` +
            'Try validate again.')
        return readLimited(response, maxBytes, () => new ToolError(`${what} is larger than the ${maxBytes} bytes a ` +
            'checkout may download, so the hosted validate cannot check this site.'))
    }

    /**
     * Downloads the theme package `name` from the registry into the
     * checkout's `node_modules/<name>`: the version `themeRequest` names, no
     * dependency of it, nothing from another host.
     */
    async function addTheme(dir, siteDir, name, signal) {
        const request = await themeRequest(siteDir, name)
        if (!request) return
        const what = `The theme package ${name}`
        const metadata = await fromRegistry(`${NPM_REGISTRY}${name.replace('/', '%2f')}`, {
            maxBytes: MAX_PACKUMENT_BYTES, accept: 'application/vnd.npm.install-v1+json', what: `the registry entry of ${name}`, signal,
        })
        if (!metadata) throw new ToolError(`${what} is not on the npm registry. Publish it, or keep the theme in the ` +
            'repository (theme: ./themes/<name> in config/app.yaml).')
        let packument
        try {
            packument = JSON.parse(metadata.toString('utf8'))
        } catch {
            throw new ToolError(`The npm registry sent no readable entry for ${name}. Try validate again.`)
        }
        const version = pickVersion(packument, request)
        const wanted = 'version' in request ? request.version : request.spec
        if (!version) throw new ToolError(`${what} has no version "${wanted}" on the npm registry. Install an ` +
            `existing version (npm install ${name}) and commit package.json and the lockfile.`)
        const tarballUrl = packument.versions[version]?.dist?.tarball
        if (typeof tarballUrl !== 'string' || !tarballUrl.startsWith(NPM_REGISTRY)) {
            throw new ToolError(`The npm registry names no download of ${name}@${version} on ${NPM_REGISTRY}, so the ` +
                'hosted validate cannot fetch it.')
        }
        const tarball = await fromRegistry(tarballUrl, { maxBytes: maxThemeBytes, accept: 'application/octet-stream', what: `${what} (${version})`, signal })
        if (!tarball) throw new ToolError(`The npm registry has no download of ${name}@${version}. Try validate again.`)
        const target = path.join(siteDir, 'node_modules', ...name.split('/'))
        await fs.rm(target, { recursive: true, force: true })
        await fs.mkdir(target, { recursive: true })
        await unpack(tarball, dir, target, `${what} (${version})`, signal)
    }

    return {
        /**
         * Checks out `ref` of `site` into a temporary folder, calls `use` with
         * it and deletes the folder afterwards, also when anything failed.
         *
         * @template T
         * @param {string} userId the signed-in user; one checkout each at a time
         * @param {object} source
         * @param {ReturnType<typeof import('./repo.js').createRepoClient>} source.client the user's repository client
         * @param {string} source.site `owner/name`
         * @param {string} source.ref the commit to check out
         * @param {AbortSignal} [source.signal] stops the downloads and `tar` when the client cancels
         * @param {(dir: string) => T|Promise<T>} use gets the checkout's folder
         * @returns {Promise<T>}
         */
        async withCheckout(userId, { client, site, ref, signal }, use) {
            if (busy.has(userId)) {
                throw new ToolError('Another validate of yours is still running. Wait for its result, then call validate again.')
            }
            busy.add(userId)
            let dir = null
            try {
                // undefined keeps downloadTarball's own default cap
                const tarball = await client.downloadTarball(site, ref, { maxBytes: maxTarballBytes })
                dir = await fs.mkdtemp(path.join(tmpdir, 'nera-mcp-checkout-'))
                const siteDir = path.join(dir, 'site')
                await fs.mkdir(siteDir)
                await unpack(tarball, dir, siteDir, `The repository ${site}`, signal)
                await removeLinks(siteDir)
                const theme = await themeToDownload(siteDir)
                if (theme) {
                    await addTheme(dir, siteDir, theme, signal)
                    await removeLinks(siteDir)
                }
                // also without a `theme:` in app.yaml: core reads NERA_THEME first
                refuseForeignTheme(siteDir)
                return await use(siteDir)
            } finally {
                if (dir) await fs.rm(dir, { recursive: true, force: true })
                busy.delete(userId)
            }
        },
    }
}

/** The checkouts of this server process. */
export const sharedCheckouts = createCheckouts()
