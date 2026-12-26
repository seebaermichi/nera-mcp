// The hosted `validate` (L7b): the validator of `nera validate`
// over a temporary checkout of the site's draft (or of `main` when there is
// none), made by src/hosted/checkout.js and deleted afterwards. It calls
// `validateSite` of `@nera-static/validate` itself, because `validate({ cwd })`
// of `@nera-static/nera` takes no `root`, and names the checkout as the
// validator's `root`: the validator then reads no file outside the checkout,
// whatever its default is, and reports a path that leads out as a
// `path-outside-root` record; the checkout resolves no path itself.
// `trustPackageTheme: false` holds a theme package to the same: by default the
// validator trusts one wherever Node finds it, which is right on a developer's
// machine, but a node_modules above the checkout is this server's. The
// records come back as the validator returns them, like the local tool's.
// There is no hosted `build`: it would run the site's local plugins, which is
// user code, on the server.
import { hasErrors, validateSite } from '@nera-static/validate'
import { ok, okWithData } from '../../results.js'
import { countBySeverity } from '../../tools/cli.js'
import { DRAFT_BRANCH } from '../repo.js'
import { createSiteAccess, hostedSiteInput, hostedTool } from './read.js'

/**
 * Registers the hosted `validate`.
 *
 * @param {import('@modelcontextprotocol/sdk/server/mcp.js').McpServer} server
 * @param {object} ctx
 * @param {() => Promise<ReturnType<import('../repo.js').createRepoClient>>} ctx.repos the signed-in user's repository client
 * @param {string} ctx.userId the signed-in user, whose checkouts run one at a time
 * @param {ReturnType<typeof import('../checkout.js').createCheckouts>} ctx.checkouts
 * @param {typeof validateSite} [ctx.validate] the validator (`@nera-static/validate`'s `validateSite`), called with
 *     `{ cwd, root, trustPackageTheme: false }`, `cwd` and `root` both the checkout's site folder
 */
export function registerHostedValidateTool(server, { repos, userId, checkouts, validate = validateSite }) {
    const { openSite } = createSiteAccess(repos)

    server.registerTool('validate', {
        title: 'Validate a Nera site',
        description: 'Checks a Nera site in a GitHub repository the way the build will read it, on the draft ' +
            `branch ${DRAFT_BRANCH} when it exists (your unpublished changes), else on main: config/app.yaml and ` +
            'page frontmatter parse, every page has a `layout` that exists, every Pug include resolves, the theme ' +
            'is found, and none of these paths leaves the repository (rule `path-outside-root`). Returns one ' +
            'record per finding (`file`, `line`, `severity` error|warning, `rule`, ' +
            '`message` with the fix). It takes a few seconds: the repository is downloaded for the check, plus the theme ' +
            'package when config/app.yaml names one (nothing is installed or run).',
        inputSchema: { site: hostedSiteInput },
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    }, hostedTool(async ({ site }, { signal }) => {
        const target = await openSite(site)
        const results = await checkouts.withCheckout(
            userId,
            { client: target.client, site: target.site, ref: target.ref, signal },
            (dir) => validate({ cwd: dir, root: dir, trustPackageTheme: false }),
        )
        const counts = countBySeverity(results)
        const text = results.length
            ? `"${target.site}" (${target.branch}) has ${counts.errors} error(s) and ${counts.warnings} warning(s); ` +
                'each message says how to fix it.'
            : `"${target.site}" (${target.branch}) is valid.${target.draft.exists ? ' Call publish to put the draft live.' : ''}`
        const structured = { site: target.site, branch: target.branch, ok: !hasErrors(results), counts, results }
        return results.length ? okWithData(structured, text) : ok(structured, text)
    }))
}
