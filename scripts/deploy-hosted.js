#!/usr/bin/env node
// Upgrades the hosted server to the version just released: calls Forge's
// deploy trigger and waits until the server's public /up names that version.
// Run by publish.yml's `deploy` job on the pushed tag, without `npm ci`, so it
// imports built-ins only. FORGE_DEPLOY_URL holds the token that starts a
// deploy: no message contains the URL, nor the text of an error that may
// quote it.
import { setTimeout as sleepFor } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

/** Answers `ok` and names the running version in `VERSION_HEADER`. */
export const UP_URL = 'https://mcp.nera-pro.app/up'
const VERSION_HEADER = 'X-Nera-Mcp-Version'

const REQUEST_TIMEOUT_MS = 10_000
const POLL_INTERVAL_MS = 10_000
/** Forge ends a deployment after 10 minutes; the job itself after 15. */
const POLL_LIMIT_MS = 12 * 60_000

const RELEASE_TAG = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/

/**
 * The version a release tag names.
 *
 * @param {string} [tag] e.g. `v1.14.0`
 * @returns {string} e.g. `1.14.0`
 */
export function releasedVersion(tag) {
    const match = RELEASE_TAG.exec(tag ?? '')
    if (!match) {
        throw new Error(`GITHUB_REF_NAME must be a release tag such as v1.14.0 (got ${JSON.stringify(tag ?? '')}).`)
    }
    return match[1]
}

/**
 * Forge's trigger URL with `version` added to its query, which the deploy
 * script reads as `FORGE_VAR_VERSION`.
 *
 * @param {string|undefined} deployUrl
 * @param {string} version
 * @returns {URL}
 */
export function triggerUrl(deployUrl, version) {
    if (!deployUrl?.trim()) {
        throw new Error('The secret FORGE_DEPLOY_URL is missing. Copy the deploy trigger URL from the site in Forge ' +
            'into the repository\'s Actions secrets.')
    }
    // new URL's own error quotes its input
    const url = URL.canParse(deployUrl) ? new URL(deployUrl) : null
    if (url?.protocol !== 'https:') {
        throw new Error('The secret FORGE_DEPLOY_URL is not an https URL. Copy the deploy trigger URL from the site in ' +
            'Forge again.')
    }
    url.searchParams.set('version', version)
    return url
}

/**
 * What went wrong in a failed fetch, without its message: only an error code
 * such as `ECONNREFUSED`, or `TimeoutError`.
 *
 * @param {any} error
 * @returns {string}
 */
function failureName(error) {
    const code = error?.cause?.code
    if (/^[A-Z][A-Z0-9_]*$/.test(code)) return code
    return error?.name === 'TimeoutError' ? 'TimeoutError' : 'network error'
}

/**
 * Sends one request with a timeout; the body of the answer is dropped.
 *
 * @param {typeof globalThis.fetch} fetch
 * @param {URL|string} url
 * @param {RequestInit} [init]
 * @returns {Promise<{ response?: Response, failure?: string }>} `failure` instead of a thrown error, which may quote the URL
 */
async function request(fetch, url, init) {
    try {
        const response = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
        await response.body?.cancel()
        return { response }
    } catch (error) {
        return { failure: failureName(error) }
    }
}

/**
 * Starts the deploy.
 *
 * @param {typeof globalThis.fetch} fetch
 * @param {URL} url
 */
async function startDeploy(fetch, url) {
    // a redirect (to a login page, say) is no started deploy
    const { response, failure } = await request(fetch, url, { method: 'POST', redirect: 'manual' })
    if (failure) {
        throw new Error(`Forge's deploy trigger could not be reached (${failure}).`)
    }
    if (!response.ok) {
        throw new Error(`Forge's deploy trigger answered HTTP ${response.status}. Check the secret FORGE_DEPLOY_URL.`)
    }
}

/**
 * Asks the server once which version it runs.
 *
 * @param {typeof globalThis.fetch} fetch
 * @returns {Promise<{ version?: string, state: string }>} `version` only when the server is up and names one
 */
async function runningVersion(fetch) {
    const { response, failure } = await request(fetch, UP_URL)
    if (failure) return { state: `does not answer (${failure})` }
    if (!response.ok) return { state: `answers HTTP ${response.status}` }
    const version = response.headers.get(VERSION_HEADER)
    return version ? { version, state: `runs ${version}` } : { state: 'names no version (older than 1.14.0)' }
}

/**
 * Starts the deploy of the released version and waits until the server runs
 * it. Throws when the trigger refuses or the version does not arrive in time.
 *
 * @param {object} [options]
 * @param {Record<string, string|undefined>} [options.env]
 * @param {typeof globalThis.fetch} [options.fetch]
 * @param {(ms: number) => Promise<unknown>} [options.sleep]
 * @param {() => number} [options.now] the clock the limit is measured with, in milliseconds
 * @param {number} [options.interval] the pause between two looks at `/up`, in milliseconds
 * @param {number} [options.limit] how long to wait for the version, in milliseconds
 * @param {(message: string) => void} [options.log]
 * @returns {Promise<string>} the version the server now runs
 */
export async function deployHosted({
    env = process.env,
    fetch = globalThis.fetch,
    sleep = sleepFor,
    now = Date.now,
    interval = POLL_INTERVAL_MS,
    limit = POLL_LIMIT_MS,
    log = console.error,
} = {}) {
    const version = releasedVersion(env.GITHUB_REF_NAME)
    await startDeploy(fetch, triggerUrl(env.FORGE_DEPLOY_URL, version))
    log(`Forge accepted the deploy of ${version}`)

    const deadline = now() + limit
    let seen
    for (;;) {
        const running = await runningVersion(fetch)
        if (running.version === version) return version
        if (running.state !== seen) log(`The hosted server ${running.state}, waiting for ${version}`)
        seen = running.state
        if (now() + interval > deadline) break
        await sleep(interval)
    }
    throw new Error(`The hosted server does not run ${version} after ${Math.round(limit / 60_000)} minutes: ` +
        `it ${seen}. Check whether PIN_VERSION is set in Forge's deploy script, then read the deployment's log ` +
        'in Forge.')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const version = await deployHosted()
        console.error(`The hosted server runs ${version}`)
    } catch (error) {
        console.error(`::error::${error.message}`)
        process.exitCode = 1
    }
}
