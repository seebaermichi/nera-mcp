// The hosted `add_plugin` (L7b): what `nera add` does to a site, as one commit
// on the draft branch, with no folder on a computer. The change is the CLI's
// (`pluginFiles` of `@nera-static/nera`): npm resolves the plugin into a copy
// of the site's package.json and lockfile, and the plugin's default config and
// templates come out of its package. Nothing is installed, no package code
// runs, and npm reaches the npm registry only (`registryEnv`, ../checkout.js).
// This file's own part is the refusals, the wording and the commit, which goes
// onto exactly the commit the files were made from: when the site changed
// meanwhile, nothing is committed.
import { pluginFiles as neraPluginFiles } from '@nera-static/nera'
import { z } from 'zod'
import { ok, ToolError } from '../../results.js'
import { addPluginPackage, tail } from '../../tools/cli.js'
import { LOCKFILE_TIMEOUT_MS, registryEnv } from '../checkout.js'
import { GitHubError } from '../github.js'
import { DRAFT_BRANCH, repoPath } from '../repo.js'
import { createSiteAccess, hostedSiteInput, hostedTool } from './read.js'
import { NEXT, refuseBlockedPath } from './write.js'

/** The lockfile `npm ci` prefers to package-lock.json, the one `pluginFiles` updates. */
const SHRINKWRAP = 'npm-shrinkwrap.json'
/** The largest site file handed to `pluginFiles`: a lockfile can be larger than what `read_file` returns. */
const MAX_INPUT_BYTES = 10 * 1024 * 1024

/** The users with an `add_plugin` in progress, in this server process. */
const sharedAdditions = new Set()

/**
 * Refuses a site whose file list or lockfile `pluginFiles` cannot work with.
 *
 * @param {string} site `owner/name`
 * @param {{entries: Array<{path: string}>, truncated: boolean}} tree the site's tree
 * @throws {ToolError}
 */
function refuseTree(site, tree) {
    if (tree.truncated) {
        throw new ToolError(`The repository ${site} is too large for GitHub to list in full, so add_plugin cannot ` +
            'tell which files the site already has. Nothing was committed. Add the plugin on a computer with ' +
            '`nera add`.')
    }
    if (tree.entries.some((entry) => entry.path === SHRINKWRAP)) {
        throw new ToolError(`${site} has an ${SHRINKWRAP}, which npm uses instead of package-lock.json, so the ` +
            'plugin would be missing from the site\'s build. Nothing was committed. Replace it with a ' +
            'package-lock.json in the repository (the format is the same), then call add_plugin again.')
    }
}

/**
 * Refuses a file to commit whose place in the repository is taken: below a
 * symbolic link or a file, or where a folder is.
 *
 * @param {Array<{path: string, type: string, mode: string}>} entries the site's tree
 * @param {string} file
 * @throws {ToolError}
 */
function refuseTakenPath(entries, file) {
    refuseBlockedPath(entries, repoPath(file))
    if (entries.some((entry) => entry.path === file && entry.type === 'tree')) {
        throw new ToolError(`"${file}" is a folder in the repository, and the plugin needs a file there.`)
    }
}

/** What the result's text says about the plugin's config and templates. */
function describeAdded({ config, templates }) {
    return [
        config.status === 'copied' ? `Its configuration is in ${config.file}.` : null,
        config.status === 'kept' ? `The site's own ${config.file} was kept.` : null,
        templates === 'published' ? 'Its templates are in the site\'s views/vendor folder and take effect once a layout includes them.' : null,
        templates === 'kept' ? 'The site\'s own copies of its templates were kept.' : null,
    ].filter(Boolean)
}

/**
 * Registers the hosted `add_plugin`.
 *
 * @param {import('@modelcontextprotocol/sdk/server/mcp.js').McpServer} server
 * @param {object} ctx
 * @param {() => Promise<ReturnType<import('../repo.js').createRepoClient>>} ctx.repos the signed-in user's repository client
 * @param {string} ctx.userId the signed-in user, who adds one plugin at a time
 * @param {typeof neraPluginFiles} [ctx.pluginFiles] the changed files of a site that gets a plugin (`@nera-static/nera`'s `pluginFiles`; injected so tests run no npm)
 * @param {Set<string>} [ctx.adding] the users with an `add_plugin` in progress; the process-wide set by default, since a server lives for one request only
 */
export function registerHostedPluginTool(server, {
    repos, userId, pluginFiles = neraPluginFiles, adding = sharedAdditions,
}) {
    const { openSite, readAt } = createSiteAccess(repos)

    /** One file of the site for `pluginFiles`, from the commit the call works on. */
    async function readInput(target, file) {
        const found = await readAt(target, file, 'a file', target.ref, MAX_INPUT_BYTES)
        if (!found) throw new ToolError(`"${file}" could not be read from ${target.site}.`)
        if (found.content === null) {
            throw new ToolError(`"${file}" is ${found.size} bytes, more than the ${MAX_INPUT_BYTES} bytes ` +
                'add_plugin reads.')
        }
        return found.content
    }

    /** `pluginFiles` for the site at `target.ref`; a failure says that nothing was committed. */
    async function resolveFiles(target, entries, pkg, { signal, log }) {
        try {
            return await pluginFiles(pkg, {
                // Symbolic links too: a linked config file is one the site has.
                paths: entries.filter((entry) => entry.type === 'blob').map((entry) => entry.path),
                read: (file) => readInput(target, file),
                // No `isolateNpm`: it would drop what holds npm to the registry.
                env: registryEnv(),
                lockfileTimeout: LOCKFILE_TIMEOUT_MS,
                signal,
                log,
            })
        } catch (error) {
            if (error instanceof GitHubError) throw error
            // The CLI's messages name its function, which the model does not know.
            // A cancelled call rejects with the client's reason, which can be a text.
            const reason = String(error?.message ?? error).replaceAll('pluginFiles', 'add_plugin')
            throw new ToolError(`Adding ${pkg} failed: ${reason}\nNothing was committed to ${target.site}. ` +
                (error?.code === 'registry_timeout'
                    ? 'Wait a few minutes, then call add_plugin again.'
                    : 'Fix what the message names (or wait, when the npm registry did not answer), then call ' +
                        'add_plugin again.'))
        }
    }

    /**
     * Commits `files` onto the commit they were made from. The draft is
     * created only now; when it then starts from a newer `main`, or the draft
     * moved, `commitChanges` refuses.
     */
    async function commitToDraft(target, files, pkg) {
        if (!target.draft.exists) await target.client.ensureDraft(target.site)
        try {
            const { sha } = await target.client
                .commitChanges(target.site, DRAFT_BRANCH, target.ref, files, `Add the plugin ${pkg}`)
            return sha
        } catch (error) {
            if (error.code !== 'conflict') throw error
            throw new ToolError(`${target.site} changed on GitHub while ${pkg} was being resolved, so nothing was ` +
                'committed. Call add_plugin again.')
        }
    }

    server.registerTool('add_plugin', {
        title: 'Add a Nera plugin',
        description: 'Adds an official Nera plugin to a Nera site in a GitHub repository, as one commit on the ' +
            `draft branch ${DRAFT_BRANCH} (created from main on the first change; nothing goes live until publish): ` +
            'the dependency in package.json with the updated package-lock.json, the plugin\'s default configuration ' +
            'as `config/<name>.yaml` when the site has none, and its Pug templates in ' +
            '`views/vendor/plugin-<name>/` under the site\'s views when it ships any and the site has none. The ' +
            'templates take effect once a layout includes them. Existing configuration and templates are kept. The ' +
            'plugin comes from the npm registry and none of its code runs. It can take a minute. Returns the ' +
            'committed paths as `files`; `commit` is null when the site already had everything.',
        inputSchema: {
            site: hostedSiteInput,
            plugin: z.string().describe('The plugin, as `@nera-static/plugin-<name>`, `plugin-<name>` or just `<name>` (e.g. `sitemap`, `tags`).'),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    }, hostedTool(async ({ site, plugin }, { signal }) => {
        const { pkg } = addPluginPackage(plugin)
        if (adding.has(userId)) {
            throw new ToolError('Another add_plugin of yours is still running. Wait for its result, then call add_plugin again.')
        }
        adding.add(userId)
        try {
            const target = await openSite(site)
            const tree = await target.client.readTree(target.site, target.ref)
            refuseTree(target.site, tree)

            const lines = []
            const added = await resolveFiles(target, tree.entries, pkg, { signal, log: (line) => lines.push(line) })
            const { version, config, templates } = added
            const files = added.files.map((file) => file.path)
            for (const file of files) refuseTakenPath(tree.entries, file)

            const commit = files.length ? await commitToDraft(target, added.files, pkg) : null
            const summary = commit
                ? [`Added ${pkg} ${version} to ${target.site}.`, ...describeAdded(added), NEXT]
                : [`${target.site} already has ${pkg} ${version}; nothing changed, so nothing was committed.`]
            return ok({
                site: target.site,
                plugin: pkg,
                version,
                config,
                templates,
                files,
                commit,
                branch: commit ? DRAFT_BRANCH : target.branch,
                log: tail(lines.join('\n')),
            }, summary.join(' '))
        } finally {
            adding.delete(userId)
        }
    }))
}
