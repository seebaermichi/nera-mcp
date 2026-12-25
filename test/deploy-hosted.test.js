import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { HOSTED_ORIGIN } from '../scripts/build-openai-plugin.js'
import { UP_URL, deployHosted } from '../scripts/deploy-hosted.js'

const SCRIPT = fileURLToPath(new URL('../scripts/deploy-hosted.js', import.meta.url))
const TOKEN = 'secret-token'
const DEPLOY_URL = `https://forge.example/servers/1/sites/2/deploy/http?token=${TOKEN}&branch=main`
const ENV = Object.freeze({ GITHUB_REF_NAME: 'v1.14.0', FORGE_DEPLOY_URL: DEPLOY_URL })

/** An `/up` answer naming `version`. */
const up = (version) => () => new Response('ok', { headers: { 'X-Nera-Mcp-Version': version } })

/** A fetch error as undici throws it, quoting the URL in message and cause. */
function fetchError(code) {
    const cause = Object.assign(new Error(`connect ${code} ${DEPLOY_URL}`), { code })
    return () => {
        throw new TypeError(`fetch failed for ${DEPLOY_URL}`, { cause })
    }
}

/**
 * Runs the deploy against fakes: `trigger` answers Forge's URL, `ups` the
 * looks at `/up` in order (the last one repeats). Sleeping moves the clock.
 */
async function run({ env = ENV, trigger = () => new Response('OK'), ups = [up('1.14.0')], ...options } = {}) {
    const requests = []
    const logs = []
    let time = 0
    let looks = 0
    const fetch = async (url, init) => {
        requests.push({ url: String(url), method: init.method ?? 'GET', init })
        return String(url) === UP_URL ? ups[Math.min(looks++, ups.length - 1)]() : trigger()
    }
    const outcome = await deployHosted({
        env,
        fetch,
        sleep: async (ms) => {
            time += ms
        },
        now: () => time,
        log: (message) => logs.push(message),
        ...options,
    }).then((version) => ({ version }), (error) => ({ error }))
    return { ...outcome, requests, logs, waited: time, output: [...logs, outcome.error?.stack, outcome.error?.cause].join('\n') }
}

describe('the deploy trigger', () => {
    it('is posted once, with the released version added to the URL\'s own query', async () => {
        const { version, requests } = await run()
        expect(version).toBe('1.14.0')
        expect(requests.map(({ url, method }) => [method, url])).toEqual([
            ['POST', `${DEPLOY_URL}&version=1.14.0`],
            ['GET', UP_URL],
        ])
        expect(requests.every(({ init }) => init.signal instanceof AbortSignal)).toBe(true)
        expect(requests[0].init.redirect).toBe('manual')
    })

    it.each([
        ['missing', undefined, /FORGE_DEPLOY_URL is missing/],
        ['empty, as Actions passes a secret that is not set', '', /FORGE_DEPLOY_URL is missing/],
        ['no URL', TOKEN, /FORGE_DEPLOY_URL is not an https URL/],
        ['not https', DEPLOY_URL.replace('https:', 'http:'), /FORGE_DEPLOY_URL is not an https URL/],
    ])('is not called when the secret is %s', async (_, secret, message) => {
        const { error, requests, output } = await run({ env: { ...ENV, FORGE_DEPLOY_URL: secret } })
        expect(error.message).toMatch(message)
        expect(requests).toEqual([])
        expect(output).not.toContain(TOKEN)
    })

    it.each([undefined, 'main', '1.14.0', 'v1.14', 'v1.14.0&x=1'])('is not called for the ref %s', async (ref) => {
        const { error, requests } = await run({ env: { ...ENV, GITHUB_REF_NAME: ref } })
        expect(error.message).toMatch(/must be a release tag/)
        expect(requests).toEqual([])
    })

    it.each([
        ['an error', () => new Response(DEPLOY_URL, { status: 404 }), /answered HTTP 404/],
        ['a redirect', () => new Response(null, { status: 302, headers: { location: DEPLOY_URL } }), /answered HTTP 302/],
        ['nothing', fetchError('ECONNREFUSED'), /could not be reached \(ECONNREFUSED\)/],
        ['too late', () => {
            throw new DOMException(DEPLOY_URL, 'TimeoutError')
        }, /could not be reached \(TimeoutError\)/],
        ['an unknown failure', fetchError(DEPLOY_URL), /could not be reached \(network error\)/],
    ])('fails without the URL in any output when it answers %s', async (_, trigger, message) => {
        const { error, requests, output } = await run({ trigger })
        expect(error.message).toMatch(message)
        expect(requests).toHaveLength(1)
        expect(output).not.toContain(TOKEN)
        expect(output).not.toContain('forge.example')
    })
})

describe('the wait for the released version', () => {
    it('asks the hosted server', () => {
        expect(UP_URL).toBe(`${HOSTED_ORIGIN}/up`)
    })

    it('ends when the version arrives, through a restart that fails and a server that names none', async () => {
        const { version, requests, logs } = await run({
            ups: [
                () => new Response('ok'),
                up('1.13.0'),
                up('1.13.0'),
                fetchError('ECONNRESET'),
                () => new Response('Bad Gateway', { status: 502 }),
                up('1.14.0'),
            ],
        })
        expect(version).toBe('1.14.0')
        expect(requests.filter(({ url }) => url === UP_URL)).toHaveLength(6)
        expect(logs).toEqual([
            'Forge accepted the deploy of 1.14.0',
            'The hosted server names no version (older than 1.14.0), waiting for 1.14.0',
            'The hosted server runs 1.13.0, waiting for 1.14.0',
            'The hosted server does not answer (ECONNRESET), waiting for 1.14.0',
            'The hosted server answers HTTP 502, waiting for 1.14.0',
        ])
    })

    it('does not count the version of a server that is not up', async () => {
        const down = () => new Response('unavailable', { status: 503, headers: { 'X-Nera-Mcp-Version': '1.14.0' } })
        const { error } = await run({ ups: [down] })
        expect(error.message).toMatch(/it answers HTTP 503/)
    })

    it('fails after 12 minutes, naming the running version, the pin and Forge\'s log', async () => {
        const { error, waited, output } = await run({ ups: [up('1.13.0')] })
        expect(waited).toBe(12 * 60_000)
        expect(error.message).toContain('does not run 1.14.0 after 12 minutes: it runs 1.13.0.')
        expect(error.message).toContain('PIN_VERSION')
        expect(error.message).toContain('log in Forge')
        expect(output).not.toContain(TOKEN)
    })
})

describe('the script', () => {
    /** Runs the script the way the job does, with only `env` of its own. */
    const script = (env) => spawnSync(process.execPath, [SCRIPT], {
        env: { PATH: process.env.PATH, GITHUB_REF_NAME: 'v1.14.0', ...env },
        encoding: 'utf8',
    })

    it('fails with an annotation when the secret is missing', () => {
        const { status, stderr } = script({})
        expect(status).toBe(1)
        expect(stderr).toMatch(/^::error::The secret FORGE_DEPLOY_URL is missing/)
    })

    it('keeps the URL out of the output when the real fetch fails', () => {
        // port 1 is closed on the loopback address: no network
        const { status, stdout, stderr } = script({ FORGE_DEPLOY_URL: `https://127.0.0.1:1/deploy?token=${TOKEN}` })
        expect(status).toBe(1)
        expect(stderr).toMatch(/^::error::Forge's deploy trigger could not be reached/)
        expect(stdout + stderr).not.toContain(TOKEN)
        expect(stdout + stderr).not.toContain('127.0.0.1')
    })
})
