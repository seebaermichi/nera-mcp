// The MCP server of the hosted mode (L7b). It has no folder to
// work in: the catalogs of starters, themes and plugins and the docs
// resource need none, and the site tools work on the signed-in user's GitHub
// repositories through the repository client (src/hosted/repo.js). The app
// (src/hosted/app.js) builds one per `/mcp` request, bound to the user its
// bearer token belongs to.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { registerCatalogTools } from '../catalog.js'
import { registerHostedPrompts } from '../prompts.js'
import { registerDocsResources } from '../resources.js'
import { SERVER_INFO } from '../server-info.js'
import { titlesInAnnotations } from '../tool-titles.js'
import { sharedCheckouts } from './checkout.js'
import { createRepoClient } from './repo.js'
import { registerHostedCreateTool } from './tools/create.js'
import { registerHostedPluginTool } from './tools/plugin.js'
import { registerHostedPublishTools } from './tools/publish.js'
import { registerHostedReadTools } from './tools/read.js'
import { registerHostedValidateTool } from './tools/validate.js'
import { registerHostedWriteTools } from './tools/write.js'

/**
 * The Nera mark the hosted handshake names in `serverInfo.icons`, as paths on
 * the issuer (the app serves them, see `ICON_ROUTES` in app.js). The PNG is the
 * type every icon-showing client must support, the SVG one it should.
 */
export const SERVER_ICONS = Object.freeze([
    Object.freeze({ path: '/favicon.svg', mimeType: 'image/svg+xml', sizes: Object.freeze(['any']) }),
    Object.freeze({ path: '/icon.png', mimeType: 'image/png', sizes: Object.freeze(['512x512']) }),
])

/**
 * The handshake's `serverInfo`: `SERVER_INFO`, plus the icons as absolute URLs
 * on `issuer` when there is one. A copy, so the frozen `SERVER_INFO` the stdio
 * mode and the start-up log read stays without icons.
 *
 * @param {string|URL} [issuer]
 * @returns {{ name: string, version: string, icons?: { src: string, mimeType: string, sizes: string[] }[] }}
 */
function serverInfo(issuer) {
    if (!issuer) return { ...SERVER_INFO }
    return {
        ...SERVER_INFO,
        icons: SERVER_ICONS.map(({ path, mimeType, sizes }) => ({
            src: new URL(path, issuer).href, mimeType, sizes: [...sizes],
        })),
    }
}

/**
 * Builds the hosted MCP server, with no transport attached. Without a user
 * (`userId` and `githubToken`) it offers the catalog tools and the docs and
 * catalog resources only; with one also the site tools (`create_site` among them) and the hosted prompts.
 *
 * @param {object} [options]
 * @param {typeof fetch} [options.fetch] fetches the npm registry catalogs (injected so tests stay offline)
 * @param {string} [options.userId] the signed-in user, from the bearer token's `extra`
 * @param {(userId: string) => Promise<string>} [options.githubToken] the user's GitHub token (`provider.githubToken`); throws `SignInRequiredError` when the sign-in is gone
 * @param {(token: string) => ReturnType<typeof createRepoClient>} [options.createRepo] builds the repository client (injected so tests talk to a fake GitHub)
 * @param {ReturnType<typeof import('./checkout.js').createCheckouts>} [options.checkouts] the temporary checkouts of `validate`; the process-wide ones by default, since this server lives for one request only
 * @param {typeof import('@nera-static/nera').siteFiles} [options.siteFiles] gives a new site's files for `create_site` (the CLI's `siteFiles`; injected so tests run no npm)
 * @param {typeof import('@nera-static/nera').pluginFiles} [options.pluginFiles] gives the files a plugin changes in a site for `add_plugin` (the CLI's `pluginFiles`; injected so tests run no npm)
 * @param {(ms: number) => Promise<void>} [options.sleep] the pause between `publish`'s lookups of the deploy run (injected so tests do not wait)
 * @param {string} [options.docsFile] the docs the `nera://docs/llms-full.txt` resource serves; the bundled file by default
 * @param {string|URL} [options.issuer] our public origin; with it the handshake names the Nera mark in `serverInfo.icons`
 * @returns {McpServer}
 */
export function createHostedServer({
    fetch = globalThis.fetch,
    userId,
    githubToken,
    createRepo = (token) => createRepoClient({ token }),
    checkouts = sharedCheckouts,
    siteFiles,
    pluginFiles,
    sleep,
    docsFile,
    issuer,
} = {}) {
    const server = titlesInAnnotations(new McpServer(
        serverInfo(issuer),
        {
            instructions: 'Tools for Nera, a static site generator: a site is Markdown pages rendered through Pug layouts into plain HTML. This hosted server works on your Nera sites in GitHub repositories: create_site makes a new one from a starter kit and puts it online with GitHub Pages at once (the starter\'s sample pages are public a minute or two later), list_sites finds the ones you have, get_site describes one, read_page and read_file read its files, write_page, write_file and delete_page change them as one commit each on the draft branch nera-draft, add_plugin adds an official plugin there (its package, default configuration and templates) in one commit, the draft goes live only with publish, validate checks the draft, publish merges the draft into main so the site\'s GitHub Actions workflow builds and deploys it once, and preview shows the live address and how the last deploy went. It also lists the Nera starter kits, themes and plugins. The full documentation is the resource nera://docs/llms-full.txt (online at https://nera.js.org/llms-full.txt). ' +
                'How to work with them: start with list_sites; when the user has no site, list_starters shows the ' +
                'starter kits. Before create_site, tell the user that the new site is public at once, sample pages ' +
                'included, and ask for its name (and, for a starter with `variants`, which look). Call get_site before ' +
                'editing a site; change a page by passing what read_page returned, edited, to write_page, and other ' +
                'files through read_file and write_file. When the site needs a feature it lacks, find the plugin with ' +
                'list_plugins and add it with add_plugin; its templates take effect once a layout includes them, and ' +
                'write_file changes its configuration. After changes call validate and fix every error, then ' +
                'publish; preview shows whether the deploy succeeded.',
        },
    ))
    registerCatalogTools(server, { fetch }, { hosted: true })
    registerDocsResources(server, { fetch, docsFile })
    if (userId && githubToken) {
        // The token is fetched per tool call, so a refreshed one is used and a
        // lost sign-in becomes that call's error, not the request's.
        const repos = async () => createRepo(await githubToken(userId))
        registerHostedCreateTool(server, { repos, userId, siteFiles })
        registerHostedReadTools(server, { repos })
        registerHostedWriteTools(server, { repos })
        registerHostedPluginTool(server, { repos, userId, pluginFiles })
        registerHostedValidateTool(server, { repos, userId, checkouts })
        registerHostedPublishTools(server, { repos, sleep })
        registerHostedPrompts(server)
    }
    return server
}
