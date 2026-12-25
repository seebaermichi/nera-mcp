// The HTTP app of the hosted mode (L7b): one Express app that
// is both the OAuth 2.1 authorization server and the protected MCP resource.
//
//   /.well-known/oauth-protected-resource/mcp   RFC 9728, names our issuer
//   /.well-known/oauth-authorization-server     RFC 8414 (S256 only, DCR)
//   /register /authorize /token /revoke         the SDK's `mcpAuthRouter`
//   POST /oauth/consent                         our consent page's form
//   GET  /oauth/github/callback                 GitHub's redirect back to us
//   /mcp                                        Streamable HTTP, bearer-guarded,
//                                               rate-limited per signed-in user
//   GET  /up                                    health check for uptime monitoring,
//                                               names the running version
//   GET  /favicon.ico /favicon.svg /icon.png    the Nera mark, for the browser and
//                                               the clients that show the connector
//   GET  /.well-known/openai-apps-challenge     OpenAI's domain check, only when a
//                                               token is configured
//
// The issuer is configured, never taken from the request: behind a TLS proxy
// the request says `http://127.0.0.1:…`, while every URL we publish must be the
// public `https://` one. `/mcp` is stateless — each POST gets a fresh server
// and transport, bound to the caller's token through `req.auth`, whose
// `extra.userId` picks the GitHub sign-in the site tools act as.
import { readFileSync } from 'node:fs'
import express from 'express'
import { rateLimit } from 'express-rate-limit'
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js'
import { getOAuthProtectedResourceMetadataUrl, mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { SERVER_INFO } from '../server-info.js'
import { isChallengeToken } from './config.js'
import { CONSENT_PATH } from './consent.js'
import { createHostedServer } from './mcp.js'
import { createProvider } from './provider.js'

/** Where the MCP endpoint lives; the protected resource is `<issuer>/mcp`. */
export const MCP_PATH = '/mcp'

/** GitHub's redirect back to us; the GitHub App's callback URL is `<issuer>` + this. */
export const GITHUB_CALLBACK_PATH = '/oauth/github/callback'

/** The health route for uptime monitoring: 200 `ok`, or 503 when the store fails. */
export const HEALTH_PATH = '/up'

/** The response header on `HEALTH_PATH` that names the running version, on 200 and on 503. */
const VERSION_HEADER = 'X-Nera-Mcp-Version'

/**
 * The Nera mark, served without authentication: each route's file (relative
 * to the package root, shipped through `files`) and its content type.
 */
export const ICON_ROUTES = Object.freeze([
    Object.freeze({ path: '/favicon.ico', file: 'assets/favicon.ico', type: 'image/x-icon' }),
    Object.freeze({ path: '/favicon.svg', file: 'assets/favicon.svg', type: 'image/svg+xml' }),
    Object.freeze({ path: '/icon.png', file: '.claude-plugin/icon.png', type: 'image/png' }),
])

/** OpenAI's domain check fetches the token from here (plain text, the token alone). */
export const OPENAI_CHALLENGE_PATH = '/.well-known/openai-apps-challenge'

/** One week: the icon names carry no hash, so not `immutable`. */
const ICON_CACHE_CONTROL = 'public, max-age=604800'

/** The package root, which `ICON_ROUTES` files are relative to. */
const PACKAGE_ROOT = new URL('../../', import.meta.url)

/**
 * How many requests one signed-in user may send to `/mcp` per window. The
 * SDK's auth router limits `/authorize`, `/token`, `/register` and `/revoke`
 * per address on its own.
 */
export const MCP_RATE_LIMIT = Object.freeze({ limit: 120, windowMs: 60_000 })

/** The largest JSON-RPC request body `/mcp` accepts. */
const MCP_BODY_LIMIT = '1mb'

/** A JSON-RPC error without a request id, for requests the transport never sees. */
function jsonRpcError(res, status, code, message) {
    res.status(status).json({ jsonrpc: '2.0', error: { code, message }, id: null })
}

/**
 * Checks the configured issuer: an origin only, since the SDK publishes the
 * endpoints and the authorization-server metadata at the root of it. The SDK
 * itself refuses a non-https issuer other than localhost.
 *
 * @param {string|URL} issuer
 * @returns {URL}
 */
function issuerUrl(issuer) {
    const url = new URL(issuer)
    if (url.pathname !== '/' || url.search || url.hash) {
        throw new Error(`The issuer must be an origin such as https://mcp.nera-pro.app, without a path, query or fragment (got ${url.href}).`)
    }
    return url
}

/**
 * Checks the legal pages' URLs a caller passes (the bin's come checked from
 * `readHostedConfig`): they end up in the consent page's links, so only
 * `https:` is accepted, never `javascript:` or plain http.
 *
 * @param {Record<string, string|undefined>} legal
 * @returns {Record<string, string|undefined>} `legal`
 */
function checkLegal(legal) {
    for (const [key, value] of Object.entries(legal)) {
        if (value && URL.parse(value)?.protocol !== 'https:') {
            throw new Error(`The legal page "${key}" must be an https URL.`)
        }
    }
    return legal
}

/**
 * Checks the domain-check token a caller passes (the bin's comes checked from
 * `readHostedConfig`): it is served as the whole body, so it must be the
 * token alone.
 *
 * @param {string|undefined} token
 * @returns {string|undefined} `token`
 */
function checkChallenge(token) {
    if (token !== undefined && !isChallengeToken(token)) {
        throw new Error('The OpenAI domain-check token must be printable ASCII without spaces or line breaks.')
    }
    return token
}

/**
 * Builds the hosted app. It does not listen: the bin (or a test) hands it to
 * an HTTP server.
 *
 * @param {object} options
 * @param {string|URL} options.issuer our public origin, e.g. `https://mcp.nera-pro.app`
 * @param {ReturnType<import('./store.js').createStore>} options.store
 * @param {ReturnType<import('./github.js').createGitHubClient>} options.github with `<issuer>/oauth/github/callback` as its redirect URI
 * @param {typeof fetch} [options.fetch] fetches the npm registry catalogs for the tools
 * @param {(token: string) => ReturnType<import('./repo.js').createRepoClient>} [options.createRepo] builds the site tools' repository client for a user's GitHub token
 * @param {() => number} [options.now] the clock in milliseconds
 * @param {(message: string) => void} [options.log] where failures are reported (never with a token in them)
 * @param {boolean|number|string} [options.trustProxy] Express's `trust proxy`, so the rate limits see the client's address behind a proxy
 * @param {{limit: number, windowMs: number}} [options.mcpRateLimit] requests per signed-in user and window on `/mcp`; tests pass a small one
 * @param {{ imprint?: string, privacy?: string, terms?: string }} [options.legal] the operator's legal pages (https URLs), linked on the consent page
 * @param {string} [options.openaiChallenge] the token OpenAI's domain check expects at `OPENAI_CHALLENGE_PATH`; absent, that path is a 404
 * @returns {{ app: import('express').Express, provider: ReturnType<typeof createProvider> }}
 */
export function createHostedApp({
    issuer, store, github, fetch = globalThis.fetch, createRepo, now, log = () => {}, trustProxy = false,
    mcpRateLimit = MCP_RATE_LIMIT, legal = {}, openaiChallenge,
}) {
    const base = issuerUrl(issuer)
    const challenge = checkChallenge(openaiChallenge)
    const resource = new URL(MCP_PATH, base)
    const provider = createProvider({ store, github, resource, now, log, legal: checkLegal(legal) })

    const app = express()
    app.disable('x-powered-by')
    app.set('trust proxy', trustProxy)

    // No authentication and no content: a caller only learns whether the
    // server answers, whether its database can be read, and the version this
    // process was started with (not the one installed on disk), so a deploy
    // can tell whether the new version took over.
    app.get(HEALTH_PATH, (req, res) => {
        res.set({ 'Cache-Control': 'no-store', [VERSION_HEADER]: SERVER_INFO.version }).type('text/plain')
        try {
            store.ping()
        } catch (error) {
            log(`GET ${HEALTH_PATH} failed: ${error.message}`)
            res.status(503).send('unavailable')
            return
        }
        res.send('ok')
    })

    // Read once here, so a missing file fails at start-up, not on a request.
    for (const { path, file, type } of ICON_ROUTES) {
        const body = readFileSync(new URL(file, PACKAGE_ROOT))
        app.get(path, (req, res) => {
            res.set({ 'Cache-Control': ICON_CACHE_CONTROL, 'X-Content-Type-Options': 'nosniff' }).type(type).send(body)
        })
    }

    // Public by design: OpenAI fetches it without a token. Not cached, so a
    // new token takes effect on the next check.
    if (challenge !== undefined) {
        app.get(OPENAI_CHALLENGE_PATH, (req, res) => {
            res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).type('text/plain').send(challenge)
        })
    }

    app.use(mcpAuthRouter({ provider, issuerUrl: base, resourceServerUrl: resource, resourceName: 'Nera' }))
    app.post(CONSENT_PATH, express.urlencoded({ extended: false }), (req, res) => provider.handleConsent(req, res))
    app.get(GITHUB_CALLBACK_PATH, (req, res) => provider.handleGitHubCallback(req, res))

    // Every method on /mcp passes the guard first; a token is accepted only
    // when it was issued for exactly this resource. The limiter runs after it,
    // keyed on the signed-in user: a request without a valid token gets the
    // guard's 401 and never takes a slot of anyone's budget, and one user's
    // clients (several tokens) share one budget.
    app.use(MCP_PATH, requireBearerAuth({
        verifier: provider,
        resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resource),
        expectedResource: resource,
    }), rateLimit({
        ...mcpRateLimit,
        keyGenerator: (req) => req.auth.extra.userId,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        handler: (req, res) => jsonRpcError(res, 429, -32000, 'Too many requests for this account: wait for the time in the Retry-After header, then try again.'),
    }))
    app.post(MCP_PATH, express.json({ limit: MCP_BODY_LIMIT }), async (req, res) => {
        const server = createHostedServer({
            issuer: base,
            fetch,
            userId: req.auth.extra?.userId,
            githubToken: (userId) => provider.githubToken(userId),
            createRepo,
        })
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
        // Both close calls are async; allSettled keeps a failed close from becoming an unhandled rejection.
        res.on('close', () => void Promise.allSettled([transport.close(), server.close()]))
        await server.connect(transport)
        await transport.handleRequest(req, res, req.body)
    })
    // Stateless: there is no session to stream to (GET) or to end (DELETE).
    app.all(MCP_PATH, (req, res) => {
        res.setHeader('Allow', 'POST')
        jsonRpcError(res, 405, -32000, 'Method not allowed: this server is stateless, send every request as a POST.')
    })

    // Last: a body a parser refused keeps its 4xx; anything else is a 500
    // without a stack trace in the response. `/mcp` answers in JSON-RPC, the
    // browser routes (consent, callback) in plain text.
    app.use((error, req, res, next) => {
        if (res.headersSent) {
            next(error)
            return
        }
        const clientError = error.expose && error.status >= 400 && error.status < 500
        if (!clientError) log(`${req.method} ${req.path} failed: ${error.message}`)
        const status = clientError ? error.status : 500
        const message = clientError ? error.message : 'Internal server error.'
        if (req.path === MCP_PATH) {
            const code = !clientError ? -32603 : error.type === 'entity.parse.failed' ? -32700 : -32600
            jsonRpcError(res, status, code, message)
            return
        }
        res.status(status).type('text/plain').send(message)
    })

    return { app, provider }
}
