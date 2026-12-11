import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { connect, makeRoot } from './helpers.js'

/** Wording that instructs the model or points it to another tool, which Anthropic's directory refuses in a description. */
const INSTRUCTION = new RegExp([
    String.raw`\bcall (list_|get_|read_|write_|delete_|create_|validate|publish|preview|build|add_plugin)`,
    'ask the user', 'afterwards', 'say so to the user', 'show the user', String.raw`instead\b`,
    String.raw`\bthen (validate|publish|build)`,
].join('|'), 'i')

let session

beforeEach(async () => {
    session = await connect(makeRoot().root)
})

afterEach(async () => {
    await session.close()
})

describe('the local tools\' annotations', () => {
    it('give every tool a title and all three hints as explicit booleans', async () => {
        // [readOnlyHint, destructiveHint, openWorldHint], from the plan's D1 and Step 5
        const READ = [true, false, false]
        const CATALOG = [true, false, true]
        const WRITE = [false, true, false]
        const expected = {
            list_sites: READ,
            get_site: READ,
            read_page: READ,
            read_file: READ,
            validate: READ,
            list_starters: CATALOG,
            list_themes: CATALOG,
            list_plugins: CATALOG,
            write_page: WRITE,
            write_file: WRITE,
            delete_page: WRITE,
            // a new local folder; it refuses an existing one
            create_site: [false, false, false],
            // rewrites public/, which is build output only
            build: [false, false, false],
            // starts a local process
            preview: [false, false, false],
            // installs from npm, adds files only
            add_plugin: [false, false, true],
            // replaces the live site
            publish: [false, true, true],
        }
        const { tools } = await session.client.listTools()
        expect(tools.map((tool) => tool.name).sort()).toEqual(Object.keys(expected).sort())
        for (const tool of tools) {
            const { readOnlyHint, destructiveHint, openWorldHint } = tool.annotations ?? {}
            expect(tool.title, tool.name).toMatch(/\S/)
            // Anthropic's directory reads the title from the annotations only
            expect(tool.annotations.title, tool.name).toBe(tool.title)
            // Anthropic's directory: descriptions state what a tool does, they do not instruct the model
            expect(tool.description, tool.name).not.toMatch(INSTRUCTION)
            expect([readOnlyHint, destructiveHint, openWorldHint], tool.name).toEqual(expected[tool.name])
        }
    })
})
