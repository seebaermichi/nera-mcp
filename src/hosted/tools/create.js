// The hosted `create_site` (L7b): a new Nera site as a GitHub repository, with
// no folder on a computer. Every piece of the site is the CLI's
// (`@nera-static/nera`): `siteFiles` gives what `nera new` writes, plus the
// lockfile; `createRepository`, `renderDeployWorkflow`, `enablePages` and
// `appConfigWithBasePath` give what `nera publish` does on GitHub. The order
// is the spec's: files → repository → workflow text → Pages → one commit onto
// `main`, so the push starts the deploy workflow with Pages on and `base_path`
// right. The files come first, so an npm or registry failure leaves nothing
// on GitHub; after the repository exists nothing is rolled back, and the
// error names the repository. This file's own part is the checks, the
// wording and the commit through the repository client (../repo.js).
import {
    BUNDLED_STARTERS,
    DEPLOY_WORKFLOW_PATH,
    GITHUB_APP_INSTALL_PAGE,
    appConfigWithBasePath,
    createRepository,
    enablePages,
    isValidRepoName,
    renderDeployWorkflow,
    siteFiles as neraSiteFiles,
    validateProjectName,
} from '@nera-static/nera'
import { z } from 'zod'
import { ok, ToolError } from '../../results.js'
import { tail } from '../../tools/cli.js'
import { checkoutEnv, LOCKFILE_TIMEOUT_MS } from '../checkout.js'
import { GitHubError } from '../github.js'
import { BASE_BRANCH } from '../repo.js'
import { hostedTool, RECONNECT } from './read.js'

/** The site's config file among `siteFiles`' paths, the one `base_path` goes into. */
const APP_CONFIG = 'config/app.yaml'
/** The message of the one commit that puts the site onto `main`. */
const COMMIT_MESSAGE = 'Create the site with Nera'

/** The users with a `create_site` in progress, in this server process. */
const sharedCreations = new Set()

/**
 * The npm package of a `starter` argument: an official starter by its name
 * (`blog`) or its package (`@nera-static/starter-blog`). Anything else —
 * another package, a GitHub repository, a path — is refused: `siteFiles`
 * would read a path from this server's disk and run npm on any other spec.
 *
 * @param {string} starter
 * @returns {string}
 * @throws {ToolError}
 */
function officialStarter(starter) {
    const official = BUNDLED_STARTERS.find((entry) => entry.name === starter || entry.package === starter)
    if (!official) {
        const names = BUNDLED_STARTERS.map((entry) => `\`${entry.name}\``).join(', ')
        throw new ToolError(`"${starter}" is not an official Nera starter. Pass one of ${names} (list_starters ` +
            'describes them), or leave `starter` out for a minimal site. Other packages, GitHub repositories and ' +
            'folders cannot be used as a starter here.')
    }
    return official.package
}

/**
 * The checked `name`: the repository's and the package's name. Each check
 * refuses names the other takes: `validateProjectName` a leading `.`, `-` or
 * `_`, `isValidRepoName` a trailing `.git` and more than 100 characters.
 *
 * @param {string} name
 * @returns {string}
 * @throws {ToolError}
 */
function siteName(name) {
    if (!isValidRepoName(name)) throw invalidName(name)
    try {
        return validateProjectName(name)
    } catch {
        throw invalidName(name)
    }
}

/** The error for a name the site's package or GitHub refuses. */
function invalidName(name) {
    return new ToolError(`Invalid site name "${name}". It names the GitHub repository and the site's package: use ` +
        'letters, digits, `.`, `-` and `_`, starting with a letter or digit, at most 100 characters and not ' +
        'ending in `.git` (e.g. `my-bakery`).')
}

/**
 * The files of the site as `siteFiles` resolved them, refused when one has no
 * bytes to commit (the repository client takes a text or a Buffer only).
 *
 * @param {unknown} files
 * @returns {Map<string, string|Buffer>} path → content, in the given order
 * @throws {ToolError}
 */
function fileSet(files) {
    const set = new Map()
    for (const file of Array.isArray(files) ? files : []) {
        if (typeof file?.path !== 'string' || !(typeof file.content === 'string' || Buffer.isBuffer(file.content))) {
            throw new ToolError(`Creating the site's files failed: the file "${file?.path}" came without its ` +
                'content. Nothing was created on GitHub; call create_site again.')
        }
        set.set(file.path, file.content)
    }
    if (!set.has(APP_CONFIG)) {
        throw new ToolError(`Creating the site's files failed: the site has no ${APP_CONFIG}. Nothing was created ` +
            'on GitHub; call create_site again, or with another starter.')
    }
    return set
}

/**
 * What to do after `siteFiles` failed. For npm's failures at the lockfile
 * (their `code`) no argument of the call is the usual cause, so the hint is to
 * wait; the message already names npm's own reason.
 *
 * @param {Error & {code?: string}} error
 * @returns {string}
 */
function filesHint(error) {
    if (error?.code === 'registry_timeout') {
        return 'Wait a few minutes, then call create_site again with the same arguments.'
    }
    if (error?.code === 'registry_failed') {
        return 'This is usually the npm registry and not an argument of the call: wait a few minutes, then call ' +
            'create_site again.'
    }
    return 'Fix what the message names (a `variant` the starter does not have, the npm registry not answering), ' +
        'then call create_site again.'
}

/**
 * `createRepository`'s error as the tool's own: the CLI's messages name
 * `nera publish` flags, so its cases are told apart by `code` and worded
 * here (not `invalid_name`: `siteName` ran the same check before). Any other
 * error (the repository client's, with GitHub's reason) is returned as it is.
 *
 * @param {Error & {code?: string}} error
 * @param {string} name
 * @returns {Error}
 */
function creationError(error, name) {
    if (error?.code === 'name_taken') {
        return new ToolError(`You already have a GitHub repository named "${name}", so nothing was created. Call ` +
            'create_site again with another name; if that repository is a Nera site, list_sites shows it.')
    }
    if (error?.code === 'not_permitted') {
        return new ToolError(`GitHub did not let the Nera Static GitHub App create the repository "${name}", so ` +
            'nothing was created. Ask the user to install the app on their GitHub account, or to check what it ' +
            `may do there, at ${GITHUB_APP_INSTALL_PAGE} — then call create_site again.`)
    }
    return error
}

/**
 * The error for a failure after the repository was created: nothing is rolled
 * back (the tool never deletes a repository), so it names the repository and
 * both ways on. A sign-in GitHub no longer accepts (401) keeps its hint, the
 * one `hostedTool` gives: without signing in again, no second call gets further.
 *
 * @param {{repository: string, htmlUrl: string}} created
 * @param {Error} error
 * @returns {ToolError}
 */
function setupError(created, error) {
    const signInGone = error instanceof GitHubError && error.status === 401
    const reason = signInGone ? `${error.message} ${RECONNECT}` : error.message
    return new ToolError(`The repository ${created.repository} was created on GitHub (${created.htmlUrl}), but ` +
        `setting the site up in it failed: ${reason}\nThe repository is still there, without the site. ` +
        'Ask the user to delete it on GitHub (its Settings → Delete this repository) and call create_site again, ' +
        'or call create_site with another name.')
}

/**
 * Registers the hosted `create_site`.
 *
 * @param {import('@modelcontextprotocol/sdk/server/mcp.js').McpServer} server
 * @param {object} ctx
 * @param {() => Promise<ReturnType<import('../repo.js').createRepoClient>>} ctx.repos the signed-in user's repository client
 * @param {string} ctx.userId the signed-in user, who creates one site at a time
 * @param {typeof neraSiteFiles} [ctx.siteFiles] the site as a file set (`@nera-static/nera`'s `siteFiles`; injected so tests run no npm)
 * @param {Set<string>} [ctx.creating] the users with a `create_site` in progress; the process-wide set by default, since a server lives for one request only
 */
export function registerHostedCreateTool(server, {
    repos, userId, siteFiles = neraSiteFiles, creating = sharedCreations,
}) {
    /** What follows the repository's creation: the branch, Pages and the one commit. Resolves the site's address and the commit. */
    async function setUp(client, created, files, log) {
        // The workflow, Pages and every hosted tool work on `main`; an account can have another default.
        if (created.defaultBranch !== BASE_BRANCH) {
            await client.renameBranch(created.repository, created.defaultBranch, BASE_BRANCH)
            log(`Renamed the branch ${created.defaultBranch} to ${BASE_BRANCH}.`)
        }
        const workflow = await renderDeployWorkflow()
        // Before the commit, so the workflow's first run finds Pages on.
        const pages = await enablePages({ client: client.api, repository: created, log })
        files.set(APP_CONFIG, appConfigWithBasePath(files.get(APP_CONFIG).toString(), pages.basePath))
        files.set(created.publishConfig.path, created.publishConfig.content)
        files.set(DEPLOY_WORKFLOW_PATH, workflow)
        const { sha } = await client.commitFiles(
            created.repository,
            BASE_BRANCH,
            [...files].map(([path, content]) => ({ path, content })),
            COMMIT_MESSAGE,
        )
        log(`Committed ${files.size} files to ${BASE_BRANCH} (${sha.slice(0, 7)}).`)
        return { url: pages.htmlUrl, commit: sha }
    }

    server.registerTool('create_site', {
        title: 'Create a Nera site',
        description: 'Creates a new Nera static site as a public GitHub repository on the user\'s account and puts ' +
            'it online: it makes the repository, switches GitHub Pages on and commits the site (like `nera new`), ' +
            'with its deploy workflow, in one commit. That commit starts the first deploy, so a minute or two later ' +
            'the site is public at the returned `url`, for anyone, with the starter\'s sample pages as they are. ' +
            '`name` becomes the repository\'s name and part of the address. A starter (e.g. `blank`, `blog`, ' +
            '`business`, `portfolio`) brings sample pages and a theme, and a starter with several looks takes one ' +
            'as `variant`; without a starter the site is minimal. It can take a minute (the site\'s packages are ' +
            'resolved). Returns `site` (owner/name), `url`, and the starter\'s suggested first steps as ' +
            '`firstSteps`.',
        inputSchema: {
            name: z.string().describe('The new repository\'s name, also the site\'s package name: letters, digits, `.`, `-`, `_`, starting with a letter or digit (e.g. `my-bakery`). The site is served at `https://<account>.github.io/<name>/`.'),
            starter: z.string().optional().describe('An official starter kit by name, e.g. `blog` or `@nera-static/starter-business`. Without it the site is minimal.'),
            variant: z.string().optional().describe('One look of the starter, for a starter whose catalog entry has `variants`: the `id` of one of them (e.g. `werkbank`). Needs `starter`; without it the starter\'s default look is used.'),
            title: z.string().optional().describe('The site\'s name as visitors see it (written to config/app.yaml).'),
            lang: z.string().optional().describe('The site\'s language code, e.g. `en` or `de`.'),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    }, hostedTool(async ({ name, starter, variant, title, lang }, { signal }) => {
        // Every check runs before `siteFiles`, which downloads the starter and runs npm.
        siteName(name)
        const spec = starter === undefined ? undefined : officialStarter(starter)
        if (variant !== undefined && spec === undefined) {
            throw new ToolError('`variant` needs `starter`: a variant is one look of a starter kit. Pass the ' +
                'starter too, or leave `variant` out.')
        }
        if (creating.has(userId)) {
            throw new ToolError('Another create_site of yours is still running. Wait for its result, then call create_site again.')
        }
        creating.add(userId)
        try {
            // Before the files: a lost sign-in fails the call without npm having run.
            const client = await repos()

            // Every progress line is collected for the result. `isolateNpm`
            // gives every child (npm, and the `tar` of a starter) only the PATH
            // of `env` and keeps npm's cache and logs in the folder `siteFiles`
            // removes. The call's signal stops them.
            const lines = []
            const log = (line) => lines.push(line)
            let files
            let firstSteps
            try {
                const site = await siteFiles(name, {
                    starter: spec,
                    variant,
                    name: title,
                    lang,
                    lockfile: true,
                    lockfileTimeout: LOCKFILE_TIMEOUT_MS,
                    isolateNpm: true,
                    env: checkoutEnv(),
                    signal,
                    log,
                })
                files = fileSet(site?.files)
                firstSteps = site.firstSteps ?? null
            } catch (error) {
                if (error instanceof ToolError) throw error
                throw new ToolError(`Creating the site's files failed: ${error.message}\nNothing was created on ` +
                    `GitHub. ${filesHint(error)}`)
            }

            let created
            try {
                created = await createRepository({ client: client.api, name, log })
            } catch (error) {
                throw creationError(error, name)
            }

            let online
            try {
                online = await setUp(client, created, files, log)
            } catch (error) {
                throw setupError(created, error)
            }

            const site = created.repository
            return ok(
                {
                    site,
                    url: online.url,
                    repository: created.htmlUrl,
                    commit: online.commit,
                    firstSteps,
                    log: tail(lines.join('\n')),
                },
                `Created the Nera site "${site}" (${created.htmlUrl}) and started its first deploy: in a minute or ` +
                    `two it is public at ${online.url}, for anyone, with its sample pages as they are. ` +
                    (firstSteps
                        ? 'Its starter suggests first steps (below, and in firstSteps); follow them with these tools, ' +
                            `starting with get_site with site "${site}". `
                        : `Call get_site with site "${site}" to see its pages, then edit them with write_page. `) +
                    'Call preview to see whether the deploy succeeded.' +
                    // In the text too: some clients hand the model only the text.
                    (firstSteps ? `\n\n${firstSteps}` : ''),
            )
        } finally {
            creating.delete(userId)
        }
    }))
}
