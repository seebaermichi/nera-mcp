/**
 * Makes every tool registered on `server` carry its `title` in
 * `annotations.title` too. The MCP spec's tool `title` and the older
 * `annotations.title` both name a tool for people; clients and directories
 * read one or the other (Anthropic's connector directory reads only
 * `annotations.title`), so each tool states both from the one `title` it is
 * registered with. A tool's own `annotations.title`, if it sets one, wins.
 *
 * @param {import('@modelcontextprotocol/sdk/server/mcp.js').McpServer} server
 * @returns {import('@modelcontextprotocol/sdk/server/mcp.js').McpServer} the same server
 */
export function titlesInAnnotations(server) {
    const register = server.registerTool.bind(server)
    server.registerTool = (name, config, callback) => register(name, config.title
        ? { ...config, annotations: { title: config.title, ...config.annotations } }
        : config, callback)
    return server
}
