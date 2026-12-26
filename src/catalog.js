import { CatalogError, listCatalog } from '@nera-static/nera'
import { z } from 'zod'
import { ok, okWithData, tool, ToolError } from './results.js'

/**
 * The three catalogs, as the tools and resources present them. The registry
 * search itself is the CLI's `listCatalog`: one logic, many front ends.
 */
export const KINDS = {
    starters: {
        title: 'starter kits',
        next: 'Pass `name` as `starter` to create_site; for an entry with `variants`, ask the user which look they want and pass its `id` as `variant`.',
    },
    themes: {
        title: 'themes',
        next: 'Pass `name` as `theme` to create_site.',
    },
    plugins: {
        title: 'plugins',
        next: 'Pass `name` of an official plugin to add_plugin.',
    },
}

/**
 * One catalog, from the CLI's `listCatalog`: official packages first, then
 * third-party ones. Starters fall back to the official starters bundled with
 * the CLI when the registry cannot be reached; an official starter with looks
 * carries `variants`, passed through unchanged.
 *
 * The CLI's `CatalogError` extends `Error`, not our `ToolError`, so it is
 * rethrown as a `ToolError`: the tools turn that into an `isError` result, the
 * resources into an `InvalidParams` error, both with the CLI's message.
 *
 * @param {{ fetch: typeof fetch }} ctx
 * @param {keyof typeof KINDS} kindName
 * @returns {Promise<Array<{ name: string, package: string, version: string|null, description: string, official: boolean, npm: string, variants?: Array<{ id: string, label: string }> }>>}
 * @throws {ToolError} when the registry cannot be reached or answers oddly (themes, plugins)
 */
export async function readCatalog(ctx, kindName) {
    try {
        return await listCatalog(kindName, { fetch: ctx.fetch })
    } catch (error) {
        if (error instanceof CatalogError) throw new ToolError(error.message)
        throw error
    }
}

/** What each catalog tool says about itself on the local server, where create_site makes a folder and add_plugin installs. */
const DESCRIPTIONS = {
    starters: 'Lists the Nera starter kits on npm: ready-to-edit sites with sample pages, a theme and plugins (e.g. `blog`, `business`, `portfolio`, `blank`). An entry\'s `name` is the `starter` a new site is created from. Some starters come in several looks: their entry carries `variants` (`[{ id, label }]`), and a look\'s `id` is the `variant` (without one, the starter\'s default look is used). Without a network connection it lists the official starters only.',
    themes: 'Lists the Nera themes on npm: the layouts and styles of a site, installable as a package. A starter already brings its theme; a site created without a starter takes an entry\'s `name` as its `theme`.',
    plugins: 'Lists the Nera plugins on npm: features such as navigation, tags, a sitemap, a feed, image resizing, code highlighting or a contact form. Official plugins (`official: true`) are installed into a site by their `name`.',
}

/**
 * The hosted server's wording of the same three tools: its create_site takes
 * official starters only and no `theme`. The catalog tools are also offered
 * without a signed-in user, who alone has `add_plugin`, so `list_plugins` ties
 * it to the sign-in.
 */
const HOSTED = {
    starters: {
        description: 'Lists the Nera starter kits on npm: ready-to-edit sites with sample pages, a theme and plugins (e.g. `blog`, `business`, `portfolio`, `blank`). An entry\'s `name` is the `starter` a new site is created from; this server creates sites from official starters only (`official: true`). Some starters come in several looks: their entry carries `variants` (`[{ id, label }]`), and a look\'s `id` is the `variant` (without one, the starter\'s default look is used). When the npm registry cannot be reached it lists the official starters only.',
        next: 'Pass `name` of an official starter (`official: true`) as `starter` to create_site; for an entry with `variants`, ask the user which look they want and pass its `id` as `variant`.',
    },
    themes: {
        description: 'Lists the Nera themes on npm: the layouts and styles of a site, installable as a package. On this server a new site gets its look from its starter (a starter with several looks lists them as `variants`), and an existing site names its theme in config/app.yaml.',
        next: 'create_site takes no theme here: a new site gets its look from a starter (list_starters).',
    },
    plugins: {
        description: 'Lists the Nera plugins on npm: features such as navigation, tags, a sitemap, a feed, image resizing, code highlighting or a contact form. A starter already brings some. Official plugins (`official: true`) are added to a signed-in user\'s site by their `name`.',
        next: 'For a signed-in user, add_plugin takes the `name` of an official plugin as `plugin`; get_site lists the plugins a site already has.',
    },
}

/**
 * Registers `list_starters`, `list_themes` and `list_plugins`.
 *
 * @param {import('@modelcontextprotocol/sdk/server/mcp.js').McpServer} server
 * @param {{ fetch: typeof fetch }} ctx
 * @param {object} [options]
 * @param {boolean} [options.hosted] word the tools for the hosted server (its create_site, add_plugin for a signed-in user only); the local wording by default
 */
export function registerCatalogTools(server, ctx, { hosted = false } = {}) {
    for (const kindName of Object.keys(KINDS)) {
        const kind = KINDS[kindName]
        const description = hosted ? HOSTED[kindName].description : DESCRIPTIONS[kindName]
        const next = hosted ? HOSTED[kindName].next : kind.next
        server.registerTool(`list_${kindName}`, {
            title: `List Nera ${kind.title}`,
            description,
            inputSchema: {
                query: z.string().optional().describe('Only entries whose name or description contains this text (case-insensitive), e.g. `blog`.'),
            },
            annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
        }, tool(async ({ query }) => {
            const all = await readCatalog(ctx, kindName)
            const needle = query?.toLowerCase()
            const items = needle
                ? all.filter((item) => `${item.package} ${item.description}`.toLowerCase().includes(needle))
                : all
            const structured = { [kindName]: items }
            return items.length
                ? okWithData(structured, `Found ${items.length} ${kind.title}: ${items.map((item) => item.name).join(', ')}. ${next}`)
                : ok(structured, `No ${kind.title} found${query ? ` for "${query}"` : ''}.`)
        }))
    }
}
