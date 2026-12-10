// The hosted mode's consent page (L7b; it asks on every sign-in and remembers
// no approval). Any client can register itself via DCR, and GitHub does not
// ask again once a user has authorized the "Nera Static" App — so without a
// page of our own, a link to our `/authorize` with an attacker's client would
// sign a victim in silently and hand the code to the attacker's redirect URI
// (the "confused deputy" of the MCP authorization spec). This page names the
// client and where it sends the user, and only its Approve button goes on to
// GitHub.
//
// The page is bound to the browser that opened it: a random token sits both in
// an HttpOnly cookie and in the form, and the store keeps only its hash. A
// forged POST from another site cannot know this browser's token, so its form
// field never matches the cookie, whatever SameSite does; and a state an
// attacker approved in their own browser is refused at the GitHub callback,
// which checks the same cookie.
import { createHash } from 'node:crypto'
import { escapeHtml } from '@nera-static/plugin-utils/html'

/** Where the consent form posts to; step 3 mounts the route here. */
export const CONSENT_PATH = '/oauth/consent'

/** The browser-binding cookie. `__Host-`: Secure, Path=/, no Domain, so no subdomain can set it. */
export const CONSENT_COOKIE = '__Host-nera-consent'

const STYLE = `
body {
    font: 16px/1.5 system-ui, sans-serif; max-width: 32rem; margin: 3rem auto; padding: 0 1rem;
    color: #1f2328; background: #fff;
}
h1 { font-size: 1.4rem; }
.client { font-weight: 600; overflow-wrap: anywhere; }
.host { font-family: ui-monospace, monospace; overflow-wrap: anywhere; }
.actions { display: flex; gap: 0.75rem; margin-top: 2rem; }
button {
    font: inherit; padding: 0.5rem 1.25rem; border-radius: 6px; border: 1px solid #d0d7de;
    background: #f6f8fa; cursor: pointer;
}
button[value="approve"] { background: #1f883d; border-color: #1f883d; color: #fff; }
footer { margin-top: 3rem; font-size: 0.875rem; color: #59636e; }
footer a { color: inherit; }
@media (prefers-color-scheme: dark) {
    body { color: #e6edf3; background: #0d1117; }
    footer { color: #9198a1; }
    button { background: #21262d; border-color: #30363d; color: #e6edf3; }
}
`

/**
 * The page allows its own inline style block and its icon (served by the app
 * from its own origin, see `ICON_ROUTES`) and nothing else; no framing.
 */
const CONTENT_SECURITY_POLICY = [
    'default-src \'none\'',
    `style-src 'sha256-${createHash('sha256').update(STYLE).digest('base64')}'`,
    'img-src \'self\'',
    'frame-ancestors \'none\'',
    'base-uri \'none\'',
    // No `form-action`: browsers apply it to the redirect that follows the
    // POST too, and that goes to GitHub or to the client's redirect URI.
].join('; ')

/** Headers for every response of the consent flow: never cached, never framed. */
export const CONSENT_HEADERS = Object.freeze({
    'Cache-Control': 'no-store',
    'Content-Security-Policy': CONTENT_SECURITY_POLICY,
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
})

/** The footer's links to the operator's legal pages, in the order shown. */
const LEGAL_LINKS = Object.freeze([
    ['imprint', 'Imprint'],
    ['privacy', 'Privacy'],
    ['terms', 'Terms of use'],
])

/**
 * The footer with the operator's legal pages, or nothing when none is set.
 * The URLs come from the operator's configuration (https only, checked by
 * `readHostedConfig`) and are escaped like every other value on the page.
 *
 * @param {{ imprint?: string, privacy?: string, terms?: string }} legal
 * @returns {string}
 */
function legalFooter(legal) {
    const links = LEGAL_LINKS
        .filter(([key]) => legal[key])
        .map(([key, label]) => `<a href="${escapeHtml(legal[key])}">${label}</a>`)
    return links.length === 0 ? '' : `<footer>\n${links.join(' · \n')}\n</footer>\n`
}

/**
 * The sentence that makes approving the acceptance of the terms of use, or
 * nothing when no terms page is set. It sits in the form, right above the
 * buttons, so it is read before the user approves; its link is the footer's.
 *
 * @param {string} [terms] the terms of use URL (https, checked by `readHostedConfig`)
 * @returns {string}
 */
function termsNotice(terms) {
    if (!terms) return ''
    return `<p>By approving, you accept the <a href="${escapeHtml(terms)}">terms of use</a>.</p>\n`
}

/**
 * What the page shows as the place the client sends the user back to: the
 * host of a web redirect URI, the whole URI for a custom scheme or loopback
 * app without one.
 *
 * @param {string} redirectUri
 * @returns {string}
 */
export function redirectTarget(redirectUri) {
    const url = new URL(redirectUri)
    return url.host || url.href
}

/**
 * The consent page.
 *
 * @param {object} page
 * @param {string} [page.clientName] the client's self-declared `client_name`
 * @param {string} page.clientId
 * @param {string} page.redirectUri
 * @param {string} page.state our pending state
 * @param {string} page.csrfToken the browser-binding token, also in the cookie
 * @param {string} [page.action] where the form posts
 * @param {{ imprint?: string, privacy?: string, terms?: string }} [page.legal] the operator's legal pages, linked in the footer; with `terms`, approving accepts them
 * @returns {string} the HTML
 */
export function renderConsentPage({
    clientName, clientId, redirectUri, state, csrfToken, action = CONSENT_PATH, legal = {},
}) {
    const name = clientName?.trim() ? clientName.trim() : `An application without a name (${clientId})`
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect to Nera</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/favicon.ico" sizes="32x32">
<style>${STYLE}</style>
</head>
<body>
<h1>Connect an application to Nera?</h1>
<p><span class="client">${escapeHtml(name)}</span> wants to work on your Nera sites with your GitHub account.</p>
<p>After you approve and sign in with GitHub, you are sent back to \
<span class="host">${escapeHtml(redirectTarget(redirectUri))}</span>.</p>
<p>The name is chosen by the application itself. Approve only if you started this connection from your AI assistant \
just now and you recognise that address.</p>
<form method="post" action="${escapeHtml(action)}">
<input type="hidden" name="state" value="${escapeHtml(state)}">
<input type="hidden" name="csrf_token" value="${escapeHtml(csrfToken)}">
${termsNotice(legal.terms)}<div class="actions">
<button type="submit" name="decision" value="approve">Approve</button>
<button type="submit" name="decision" value="deny">Deny</button>
</div>
</form>
${legalFooter(legal)}</body>
</html>
`
}

/**
 * The `Set-Cookie` value for the browser-binding token. `SameSite=Lax`, not
 * `Strict`: the cookie must come along on GitHub's top-level redirect back to
 * our callback. The protection does not rest on SameSite, though — see above.
 *
 * @param {string} token
 * @param {number} maxAge seconds; 0 deletes the cookie
 */
export function consentCookie(token, maxAge) {
    return `${CONSENT_COOKIE}=${token}; Max-Age=${maxAge}; Path=/; Secure; HttpOnly; SameSite=Lax`
}

/**
 * Reads the browser-binding token from a `Cookie` request header.
 *
 * @param {string|undefined} header
 * @returns {string|undefined}
 */
export function readConsentCookie(header) {
    if (typeof header !== 'string') return undefined
    for (const part of header.split(';')) {
        const separator = part.indexOf('=')
        if (separator !== -1 && part.slice(0, separator).trim() === CONSENT_COOKIE) {
            return part.slice(separator + 1).trim() || undefined
        }
    }
    return undefined
}
