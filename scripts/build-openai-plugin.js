#!/usr/bin/env node
// Builds the plugin package for OpenAI's plugin directory,
// `dist/nera-openai-plugin-<version>.zip`, in the Agent Plugins format:
// plugin.json and mcp.json from directory/openai/ at the ZIP's root, the
// version from package.json, and the Nera mark as assets/icon.png. The
// package names only the hosted server (https://mcp.nera-pro.app/mcp, which
// clients register with by DCR); it carries no credentials or reviewer
// notes, which go into the dashboard. Run it through `npm run
// openai-plugin`; dist/ is git-ignored and never in the npm package.
// fflate (a devDependency) writes the ZIP, so the build needs no `zip`
// binary and runs on every machine the tests run on.
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { strToU8, zipSync } from 'fflate'

/** The repository root. */
export const ROOT = fileURLToPath(new URL('..', import.meta.url))
/** The plugin's sources: plugin.json without a version, and mcp.json. */
export const SOURCE = path.join(ROOT, 'directory', 'openai')
/** Where the ZIP is written (git-ignored). */
export const OUTPUT_DIR = path.join(ROOT, 'dist')
/** The hosted server's public origin, which every URL of mcp.json starts with. */
export const HOSTED_ORIGIN = 'https://mcp.nera-pro.app'
/**
 * The icon, the one the Desktop extension, the Claude Code plugin and the
 * hosted server's /icon.png use (512×512 PNG), and its path in the ZIP,
 * which plugin.json's `logo` names.
 */
export const ICON = path.join(ROOT, '.claude-plugin', 'icon.png')
export const ICON_ENTRY = 'assets/icon.png'
/** Every entry of the ZIP, in order. */
export const ENTRIES = Object.freeze(['plugin.json', 'mcp.json', ICON_ENTRY])

/**
 * The ZIP's file name for a package version.
 *
 * @param {{ version: string }} pkg
 * @returns {string}
 */
export function pluginZipName(pkg) {
    return `nera-openai-plugin-${pkg.version}.zip`
}

/**
 * Reads a JSON file of the plugin's sources.
 *
 * @param {string} name
 * @returns {Promise<object>}
 */
export async function readSource(name) {
    return JSON.parse(await fs.readFile(path.join(SOURCE, name), 'utf8'))
}

/**
 * plugin.json as it goes into the ZIP: the source with package.json's
 * version, right after `name` (the submission needs an explicit version).
 *
 * @param {object} source
 * @param {{ version: string }} pkg
 * @returns {object}
 */
export function pluginManifest(source, pkg) {
    const { $schema, name, ...rest } = source
    return { $schema, name, version: pkg.version, ...rest }
}

/**
 * The ZIP's entries as bytes, keyed by path.
 *
 * @param {{ version: string }} pkg
 * @returns {Promise<Record<string, Uint8Array>>}
 */
export async function pluginFiles(pkg) {
    const json = (value) => strToU8(`${JSON.stringify(value, null, 4)}\n`)
    return {
        'plugin.json': json(pluginManifest(await readSource('plugin.json'), pkg)),
        'mcp.json': json(await readSource('mcp.json')),
        [ICON_ENTRY]: new Uint8Array(await fs.readFile(ICON)),
    }
}

/**
 * Writes the ZIP into `outputDir` and returns its path.
 *
 * @param {object} [options]
 * @param {string} [options.outputDir]
 * @returns {Promise<string>}
 */
export async function buildOpenAiPlugin({ outputDir = OUTPUT_DIR } = {}) {
    const pkg = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8'))
    const files = await pluginFiles(pkg)
    await fs.mkdir(outputDir, { recursive: true })
    const output = path.join(outputDir, pluginZipName(pkg))
    // a fixed time keeps two builds of one version byte-identical
    await fs.writeFile(output, zipSync(files, { level: 9, mtime: new Date('2026-01-01T00:00:00Z') }))
    return output
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const output = await buildOpenAiPlugin()
        console.error(`Built ${path.relative(process.cwd(), output)}`)
    } catch (error) {
        console.error(`Could not build the OpenAI plugin: ${error.message}`)
        process.exitCode = 1
    }
}
