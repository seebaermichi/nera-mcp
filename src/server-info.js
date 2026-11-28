import { ownVersion } from '@nera-static/plugin-utils/packages'

/**
 * The name and version both modes report in the MCP handshake and in their
 * start-up log line. The version is read from this package's own
 * `package.json`, wherever it is installed or bundled.
 */
export const SERVER_INFO = Object.freeze({
    name: '@nera-static/mcp',
    version: ownVersion(import.meta.url),
})
