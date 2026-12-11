// The hosted mode's configuration (L7b), read by the bin before anything else
// of `src/hosted/` loads. It imports nothing of `src/hosted/` on purpose: the
// bin calls it before it knows whether this Node has `node:sqlite`, which
// `store.js` needs.
// Values come from the environment, never from the command line, so no secret
// shows up in `ps`; no error message ever quotes a value.
import { satisfiesFloor } from '@nera-static/plugin-utils/guard'

/** The environment variables the hosted mode needs, with what each one is. */
export const HOSTED_ENV = Object.freeze({
    NERA_MCP_ISSUER: 'our public origin, e.g. https://mcp.nera-pro.app',
    NERA_MCP_DB: 'the SQLite file for clients and tokens',
    NERA_MCP_TOKEN_KEY: 'the key that encrypts GitHub tokens (openssl rand -base64 32)',
    NERA_MCP_GITHUB_CLIENT_ID: 'the GitHub App\'s client ID',
    NERA_MCP_GITHUB_CLIENT_SECRET: 'the GitHub App\'s client secret',
})

/**
 * The optional environment variables for the operator's legal pages, linked
 * from the consent page's footer, with the key each one gets in `legal`.
 */
export const LEGAL_ENV = Object.freeze({
    NERA_MCP_IMPRINT_URL: 'imprint',
    NERA_MCP_PRIVACY_URL: 'privacy',
    NERA_MCP_TERMS_URL: 'terms',
})

/**
 * The optional environment variable with the token OpenAI's domain check
 * expects at `/.well-known/openai-apps-challenge`.
 */
export const OPENAI_CHALLENGE_ENV = 'NERA_MCP_OPENAI_CHALLENGE'

/** A domain-check token: printable ASCII, no whitespace, so the body is the token and nothing else. */
const CHALLENGE_TOKEN = /^[\x21-\x7e]+$/

/**
 * Whether `text` can be served as OpenAI's domain-check token.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function isChallengeToken(text) {
    return CHALLENGE_TOKEN.test(text)
}

/** The first Node releases with an unflagged `node:sqlite` on the 22 and 23 lines. */
const SQLITE_SINCE = Object.freeze({ 22: '22.13.0', 23: '23.4.0' })
/** The floor for every other line: 24 and later have it from their first release, older lines never. */
const SQLITE_OTHER_LINES = '24.0.0'

/** A configuration the hosted mode cannot start with; the message is safe to print. */
export class HostedConfigError extends Error {
    constructor(message) {
        super(message)
        this.name = 'HostedConfigError'
    }
}

/**
 * Whether a Node version has `node:sqlite` without a flag: 22.13+, 23.4+, 24+.
 *
 * @param {string} version `process.versions.node`, e.g. `22.12.0`
 * @returns {boolean}
 */
export function hasNodeSqlite(version) {
    const major = Number.parseInt(version, 10)
    return satisfiesFloor(version, SQLITE_SINCE[major] ?? SQLITE_OTHER_LINES)
}

/**
 * Reads the hosted mode's settings from `env`. Every missing variable is named
 * in one error, so the operator fixes them in one go.
 *
 * @param {Record<string, string|undefined>} env usually `process.env`
 * @returns {{ issuer: string, db: string, tokenKey: string, githubClientId: string, githubClientSecret: string, legal: { imprint?: string, privacy?: string, terms?: string }, openaiChallenge?: string }}
 * @throws {HostedConfigError} when a variable is missing or empty, a legal page's URL is not https, or the domain-check token is malformed
 */
export function readHostedConfig(env) {
    const missing = Object.keys(HOSTED_ENV).filter((name) => !env[name]?.trim())
    if (missing.length > 0) {
        const lines = missing.map((name) => `  ${name}  ${HOSTED_ENV[name]}`)
        throw new HostedConfigError(`the hosted mode (--http) needs these environment variables:\n${lines.join('\n')}`)
    }
    return {
        issuer: env.NERA_MCP_ISSUER.trim(),
        db: env.NERA_MCP_DB.trim(),
        tokenKey: env.NERA_MCP_TOKEN_KEY.trim(),
        githubClientId: env.NERA_MCP_GITHUB_CLIENT_ID.trim(),
        githubClientSecret: env.NERA_MCP_GITHUB_CLIENT_SECRET.trim(),
        legal: readLegalUrls(env),
        openaiChallenge: readOpenAiChallenge(env),
    }
}

/**
 * Reads OpenAI's domain-check token, trimmed; unset or blank → `undefined`.
 *
 * @param {Record<string, string|undefined>} env
 * @returns {string|undefined}
 * @throws {HostedConfigError} naming the variable when the token holds whitespace or a non-printable character
 */
function readOpenAiChallenge(env) {
    const text = env[OPENAI_CHALLENGE_ENV]?.trim()
    if (!text) return undefined
    if (!isChallengeToken(text)) {
        throw new HostedConfigError(`${OPENAI_CHALLENGE_ENV} must be the token OpenAI shows for the domain check: ` +
            'printable ASCII without spaces or line breaks.')
    }
    return text
}

/**
 * Reads the legal pages' URLs; an unset or blank variable is left out. Only
 * `https:` passes, so no `javascript:` or plain-http link reaches the page.
 *
 * @param {Record<string, string|undefined>} env
 * @returns {{ imprint?: string, privacy?: string, terms?: string }}
 * @throws {HostedConfigError} naming the variable whose value is not an https URL
 */
function readLegalUrls(env) {
    const legal = {}
    for (const [name, key] of Object.entries(LEGAL_ENV)) {
        const text = env[name]?.trim()
        if (!text) continue
        if (URL.parse(text)?.protocol !== 'https:') {
            throw new HostedConfigError(`${name} must be an https URL, e.g. https://example.org/${key}.`)
        }
        legal[key] = text
    }
    return legal
}

/**
 * Turns `--trust-proxy` into Express's `trust proxy` setting: a number of
 * hops (`1`), or the addresses/subnets to trust (`loopback`, `10.0.0.0/8`).
 * Absent means no proxy is trusted.
 *
 * @param {string|undefined} value
 * @returns {false|number|string}
 */
export function parseTrustProxy(value) {
    if (value === undefined) return false
    const text = value.trim()
    if (text === '') throw new HostedConfigError('--trust-proxy needs a value: a number of proxies (e.g. 1) or the addresses to trust (e.g. loopback).')
    return /^\d+$/.test(text) ? Number(text) : text
}

/**
 * Turns `--port` into a TCP port; `0` picks a free one.
 *
 * @param {string|undefined} value
 * @param {number} fallback
 * @returns {number}
 */
export function parsePort(value, fallback) {
    if (value === undefined) return fallback
    const port = /^\d+$/.test(value.trim()) ? Number(value) : NaN
    if (!(port >= 0 && port <= 65535)) throw new HostedConfigError('--port must be a number from 0 ' +
        `to 65535 (got ${value}).`)
    return port
}
