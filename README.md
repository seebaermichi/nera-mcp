# @nera-static/mcp

[![Test](https://github.com/seebaermichi/nera-mcp/actions/workflows/test.yml/badge.svg)](https://github.com/seebaermichi/nera-mcp/actions/workflows/test.yml)
[![npm version](https://img.shields.io/npm/v/@nera-static/mcp)](https://www.npmjs.com/package/@nera-static/mcp)

An [MCP](https://modelcontextprotocol.io) server for the [Nera](https://github.com/seebaermichi/nera) static site generator. It lets an AI assistant create, edit, check, preview and publish Nera sites, in two ways:

-   **In claude.ai or ChatGPT, with nothing to install:** connect the hosted server at `https://mcp.nera-pro.app/mcp`. Your sites live in your own GitHub repositories and go online with GitHub Pages. See [Use it in claude.ai and ChatGPT](#use-it-in-claudeai-and-chatgpt).
-   **On your computer:** Claude Code, Claude Desktop, Cursor, Codex or any other MCP client starts the server locally, and it works on the sites in one folder, and nowhere else.

📖 **Documentation:** [nera.js.org](https://nera.js.org)

The local server is one command:

```bash
npx -y @nera-static/mcp --root ~/Sites
```

The client starts this command itself; you only add it to the client's configuration (below). `--root` is the folder the server may work in: every site it creates lands there, and every path a tool takes is checked against it (no `..`, no absolute path outside it, no symlink leading out).

## Use it in claude.ai and ChatGPT

The hosted Nera server runs at `https://mcp.nera-pro.app/mcp`. You need a GitHub account and an assistant that can add a remote MCP server:

-   **claude.ai** (and the Claude apps on desktop and mobile): Settings → Connectors → **Add custom connector**, name it `Nera` and paste the URL. Custom connectors are not available on every Claude plan; on a Team or Enterprise plan an Owner adds the connector for the organization first.
-   **ChatGPT**: turn on developer mode (Settings → Apps → Advanced settings), then create an app with the URL and OAuth as its authentication. Developer mode is not available on every ChatGPT plan.

The menus are the assistants' own and may move. Once Nera is listed in an assistant's connector directory, you can add it from there without the URL.

**Signing in.** When you connect, a page on `mcp.nera-pro.app` names the assistant that asks for access. After you approve, you sign in at GitHub itself (Nera never sees your password) and authorize the **Nera Static** GitHub App. The assistant then works only on repositories that app may reach:

-   Install the app on your GitHub account at [github.com/apps/nera-static](https://github.com/apps/nera-static/installations/new), with **All repositories**, or with **Only select repositories** and the repositories of your existing Nera sites. A site the assistant creates joins the installation by itself. An account with no repository yet can only choose All repositories.
-   You can change or remove that access at any time in your GitHub settings (Applications → Nera Static → Configure).

**What the assistant can do.** Make a new site from a starter kit (a blog, a photo or travel blog, a business or portfolio site): a public repository on your account, published with GitHub Pages. The starter's sample pages are public a minute or two later, so replace them before you share the address. Read and change pages and other files, add an official Nera plugin (tags, a sitemap, a contact form), check the site for errors, publish, and tell you the address and how the last deploy went. Ask it, for example: "Make me a website for my bakery with our opening hours and a contact page."

**Draft, then publish.** Every change to an existing site is a commit on the branch `nera-draft` of the site's repository. Nothing goes live until you ask the assistant to publish: then the draft is merged into `main` and the site's GitHub Actions workflow builds and deploys it once. Changing a page or a file, deleting a page and publishing are marked as actions that change or replace something, so your assistant may ask you to confirm each one.

The hosted server keeps no copy of your sites, only what it needs for the sign-in ([Data the hosted service keeps](#data-the-hosted-service-keeps)). Imprint, privacy policy and terms of use (in German): [nera-pro.app/impressum](https://nera-pro.app/impressum), [nera-pro.app/datenschutz](https://nera-pro.app/datenschutz#mcp), [nera-pro.app/agb](https://nera-pro.app/agb#mcp). English translations of the privacy policy and terms for this service, with the German versions binding: [nera-pro.app/privacy](https://nera-pro.app/privacy#mcp), [nera-pro.app/terms](https://nera-pro.app/terms#mcp). Questions and problems: [GitHub issues](https://github.com/seebaermichi/nera-mcp/issues).

## Requirements

For the local server (the hosted one needs only a browser and a GitHub account):

-   Node.js **22.12 or later** (`node --version`), with `npx`. Not needed for the Claude Desktop extension, which brings its own.
-   For `publish`: a GitHub account (and a Netlify account if you host there)

## Install

### Claude Desktop extension

The easiest way, and no Node.js needed: Claude Desktop runs the server on the Node it ships, and the extension brings npm along.

1. Download `nera-mcp-<version>.mcpb` from the [latest release](https://github.com/seebaermichi/nera-mcp/releases/latest).
2. Double-click it and choose **Install** in Claude Desktop.
3. Pick your **Sites folder** when Claude Desktop asks for it: the folder your sites live in.

The extension runs on macOS and Windows. To update, install the `.mcpb` of a newer release.

### Claude Code plugin

The plugin brings the server and the Nera skill, which teaches Claude how a Nera site is built, in one install:

```bash
claude plugin marketplace add seebaermichi/nera-mcp
claude plugin install nera@nera
```

or, inside Claude Code 2.1.275 or later, in one step:

```text
/plugin install nera --marketplace seebaermichi/nera-mcp
```

Claude Code asks for your **Sites folder** when the plugin is enabled. The plugin starts the server with `npx`, so it needs Node.js (see Requirements).

### Manual configuration

To add the server to a client yourself, replace `/Users/you/Sites` below with the folder your sites should live in. It must exist. Use an absolute path: clients do not expand `~` in their configuration files.

#### Claude Code

```bash
claude mcp add --transport stdio nera -- npx -y @nera-static/mcp --root /Users/you/Sites
```

Add `--scope user` to have it in every project, or `--scope project` to share it through the project's `.mcp.json`.

#### Claude Desktop

Without the extension: Settings → Developer → **Edit Config** opens `claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/`, Windows: `%APPDATA%\Claude\`). Add the server and restart Claude Desktop:

```json
{
    "mcpServers": {
        "nera": {
            "command": "npx",
            "args": ["-y", "@nera-static/mcp", "--root", "/Users/you/Sites"]
        }
    }
}
```

#### Cursor

Add the same `mcpServers` entry to `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project).

#### Codex

```bash
codex mcp add nera -- npx -y @nera-static/mcp --root /Users/you/Sites
```

or in `~/.codex/config.toml`:

```toml
[mcp_servers.nera]
command = "npx"
args = ["-y", "@nera-static/mcp", "--root", "/Users/you/Sites"]
```

## What the assistant gets

A **site** is a folder under the root (or the root itself) whose `package.json` depends on `@nera-static/nera`. Tools that work on a site take `site`, its path relative to the root (`.` for the root itself); file tools take a path relative to the site.

### Tools

| Tool | Does |
| --- | --- |
| `list_starters`, `list_themes`, `list_plugins` | The starter kits, themes and plugins on npm, official ones first; a starter that comes in several looks lists them as `variants` (`[{ id, label }]`); offline, `list_starters` falls back to the official starters |
| `create_site` | Creates a site as `nera new` does (`name`, optional `starter`, `variant`, `theme`, `title`, `lang`; `variant` is the `id` of one of the starter's `variants`, left out it gets the starter's default look) and installs its packages; returns the starter's first steps as `firstSteps` |
| `list_sites` | The Nera sites under the root |
| `get_site` | A site's configuration, pages, plugins and theme |
| `read_page`, `write_page`, `delete_page` | A Markdown page with its frontmatter; `write_page` refuses frontmatter without `layout` |
| `read_file`, `write_file` | Configuration, templates and assets inside a site |
| `add_plugin` | Installs an official plugin (`@nera-static/plugin-<name>`, `plugin-<name>` or `<name>`) as `nera add` does: the package, its default config and its templates |
| `build` | `nera build`, optionally with the output checks (`check: true`) |
| `validate` | `nera validate`: the site's layouts, includes and YAML, as `{ file, line, severity, rule, message }` records |
| `preview` | Starts `nera dev` and returns the local address; `stop: true` stops it |
| `publish` | `nera publish` to GitHub Pages or Netlify; returns the sign-in code for you, then the live address |

`create_site`, `add_plugin`, `validate` and the catalogs call `@nera-static/nera`'s own functions inside the server; `build`, `preview` and `publish` run commands, through the site's own `@nera-static/nera` when it has one installed, so the assistant gets the same results as you do in a terminal. A preview or a publish keeps running between calls and stops when the client closes the server.

### Resources

| URI | Holds |
| --- | --- |
| `nera://docs/llms-full.txt` | The complete Nera documentation, bundled with this release |
| `nera://catalog/starters`, `nera://catalog/themes`, `nera://catalog/plugins` | The catalogs as JSON |
| `nera://site/{site}/AGENTS.md` | A site's `AGENTS.md` (`nera://site/AGENTS.md` for a site in the root itself) |

### Prompts

| Prompt | Walks through |
| --- | --- |
| `new_business_website` | A new business website from the business starter |
| `new_blog` | A new blog from the blog starter |
| `add_page` | Adding a page or a post to a site |
| `put_site_online` | Building, checking and publishing a site |

## Privacy and safety

-   The server only touches files below `--root`. A path outside it is refused with an error, never quietly corrected.
-   It never asks for input and never prompts in a terminal; long-running commands run in the background and are stopped when the server exits.
-   `publish` signs in through GitHub's device flow: you enter the code in your browser. Tokens stay where `nera publish` keeps them (the system keychain, or a file only you can read) and are never returned to the assistant or written into a site.
-   The catalogs are read from the public npm registry (the starters fall back to the official list when it cannot be reached). `create_site` and `add_plugin` install packages from npm. Nothing else leaves your computer unless you publish.

## Compatibility

-   Node.js 22.12 or later (22.13 or later for the hosted mode, `--http`)
-   Brings `@nera-static/nera` 1.38.0 or later for sites that have none installed. A site with its own CLI installed runs that one: `build` needs 1.9.0 or later (`--json`), `publish` 1.27.0 or later for GitHub Pages and Netlify alike (its sign-in events), and refuses an older one. `npm update` in the site brings it up to date.

## Hosted mode (for operators)

`nera-mcp --http` runs the server for MCP clients that cannot start a local process, such as claude.ai and ChatGPT. This section is for whoever runs such a server; to use the public one at `https://mcp.nera-pro.app/mcp`, see [Use it in claude.ai and ChatGPT](#use-it-in-claudeai-and-chatgpt). The hosted server has no folder to work in, so `--root` is refused together with `--http`: the signed-in user's GitHub repository is the working copy.

### Hosted tools

Besides the catalog tools (`list_starters`, `list_themes`, `list_plugins`), a signed-in user gets the site tools, acting as that GitHub user. A **site** is a repository as `owner/name` that the GitHub App reaches with the user's token and whose `package.json` depends on `@nera-static/nera`; any other repository is refused. Paths are relative to the repository root; `..`, absolute paths, backslashes, symbolic links, `.git` and files that can hold secrets (`.env*`, `.npmrc`) are refused.

| Tool | Does |
| --- | --- |
| `create_site` | A new site without a computer: creates a public repository on the user's account, switches GitHub Pages on and commits the site as `nera new` writes it, with the deploy workflow, in one commit on `main` (`name`, optional `starter`, `variant`, `title`, `lang`); returns `site`, `url`, `repository`, `commit`, `firstSteps` and `log` |
| `list_sites`, `get_site` | The user's Nera sites; one site's configuration, folders, theme, plugins, pages and unpublished draft commits |
| `read_page`, `read_file` | A page with its frontmatter, or a text file, from `nera-draft` while it exists, else from `main` |
| `write_page`, `write_file`, `delete_page` | One commit per call, with the `message` the model passes, on the draft branch `nera-draft` (created from `main` by the first write) |
| `add_plugin` | What `nera add` changes in a site, as one commit on `nera-draft`: an official plugin (`plugin`, as `@nera-static/plugin-<name>`, `plugin-<name>` or `<name>`) in `package.json` and `package-lock.json`, its default config and its templates; returns `version`, `config`, `templates`, the committed paths as `files`, `commit` (null when the site already had everything) and `log` |
| `validate` | The validator of `nera validate` on a temporary checkout of the draft, as `{ file, line, severity, rule, message }` records |
| `publish` | Merges `nera-draft` into `main` in one push and deletes it; returns the merge commit, the deploy run and the site's address |
| `preview` | The site's address, its latest deploy run and the number of unpublished draft commits |

Every hosted tool names a `title`, in the tool and in its annotations (`annotations.title`, which Anthropic's connector directory reads), describes only what it does (the order of the tools is in the server's instructions and the tools' results, as the directory asks), and states `readOnlyHint`, `destructiveHint` and `openWorldHint` as explicit booleans, which clients use to decide when to ask the user. `list_sites`, `get_site`, `read_page`, `read_file`, `validate`, `preview` and the catalog tools are read-only; `write_page`, `write_file` and `delete_page` are destructive (they overwrite or delete a file on the draft); `create_site` is not destructive (it refuses an existing name) but open-world (a public repository and site); `add_plugin` is not destructive (it keeps existing configuration and templates) but open-world (it reads npm); `publish` is destructive and open-world (it replaces the live site). The catalog tools are open-world too (they read npm). The local server's tools state the three hints too, the reads, `validate`, the writes and `publish` as here, and the rest with values of their own: `create_site` is neither read-only nor destructive and closed-world (a new folder on this computer), `build` and `preview` are neither read-only nor destructive, and `add_plugin` is as here (it installs from npm).

Changes collect on `nera-draft` and deploy only with `publish`. The site's deploy workflow (`.github/workflows/deploy.yml`, as `nera publish` sets it up) runs on pushes to `main` only, so a batch of changes is built and deployed once, which matters for Netlify's build credits. `publish` without unpublished commits pushes nothing, and one whose changes another call put live first reports `published: false`. A merge conflict (someone changed `main` in the meantime) is reported with the hint to merge the draft on GitHub. The site's address comes from GitHub Pages, else from `origin` in `config/app.yaml`. A write keeps an existing file's git mode, so an executable script stays executable.

`create_site` takes the official starters only (by name, e.g. `blog`, or as `@nera-static/starter-blog`; left out, the minimal site): another package, a GitHub repository or a path is refused before anything runs. It has no `theme` input, creates public repositories only and publishes to GitHub Pages only. Netlify is out of scope, because the hosted server has no Netlify sign-in; a site that `nera publish` set up for Netlify on a computer is still edited and published with the other tools. The site's files are made first (npm resolves the lockfile on the server, with no install scripts, for at most 60 seconds), so a failure there leaves nothing on GitHub. That npm gets no environment variable of the server but `PATH` (no proxy settings either) and reads no `.npmrc`. When something fails after the repository exists, the error names the repository; the tool never deletes one. An account whose default branch is not `main` gets it renamed to `main` in the new repository, and each user runs one `create_site` at a time (per server process). The commit starts the first deploy, so the starter's sample pages are public a minute or two later.

`add_plugin` takes official plugins only and installs nothing on the server: npm resolves the plugin into a copy of the site's `package.json` and lockfile, and the plugin's package is downloaded and unpacked in a temporary folder that is removed afterwards. No code of the plugin or the site runs. npm reaches `https://registry.npmjs.org/` only: every other host goes to a dead proxy, git is switched off, and the user and global npm configuration of the server are not read. Resolving takes at most 60 seconds, then npm is stopped and nothing is committed. A site whose `package.json` or lockfile takes a package from anywhere else (git, a URL, a local path, a workspace) is refused, and so are one with an `npm-shrinkwrap.json` (which `npm ci` prefers to the updated `package-lock.json`), a repository too large for GitHub to list in full, and a plugin file whose place is below a symbolic link or a file, or is taken by a folder. The commit goes onto exactly the commit the files were made from: when the site changed meanwhile, nothing is committed and the error says to call again. Existing config and templates are kept, and a site that already has everything gets no commit. The templates take effect once a layout includes them. Each user runs one `add_plugin` at a time (per server process). Needs `npm` and `tar` on the server's PATH.

The hosted server also offers the resources `nera://docs/llms-full.txt` and `nera://catalog/{starters,themes,plugins}`, and four prompts worded for its tools: `new_business_website` and `new_blog` (create_site → write_page → validate → publish; arguments `business` or `topic`, and `name` for the repository) and `add_page` and `put_site_online` (write_page → validate → publish). A site's `AGENTS.md` is read with `read_file`. The catalog tools are worded for the hosted `create_site` (official starters, no `theme`), and `list_plugins` ties `add_plugin` to a signed-in user.

There is no hosted `build`: it would run the site's local plugins, which is user code, on the server. The site's own GitHub Actions run builds it. `validate` runs no code of the site either: it downloads the repository's tarball (at most 50 MB, at most 200 MB unpacked), unpacks it with the system `tar` into a temporary folder, deletes every symbolic link and runs no npm. The validator gets the checkout as its `root` and opens no file outside it: a `folders.*`, a `theme`, a page `layout` or a Pug `include`/`extends` that leaves the repository is a `path-outside-root` error in the result, with the same message whether the target exists or not. A theme package must lie inside the checkout too (`trustPackageTheme: false`), so a `theme` that is neither a local folder (`./…`) nor a package name, that the site does not list in its `package.json` or lockfile, or that only the server has installed is the same error. When `config/app.yaml` names a theme package, only that package is downloaded from `https://registry.npmjs.org/` (the version the lockfile pins, else the highest match of the `package.json` range or tag; no dependencies, no redirects, at most 20 MB). The checkout is deleted afterwards, whatever happened, and each user runs one checkout at a time (per server process). Needs `tar` on the server's PATH.

### Running it

It is an OAuth 2.1 authorization server in front of a Streamable HTTP endpoint at `/mcp`. Clients register themselves (dynamic client registration) and sign in with PKCE; the sign-in itself is delegated to a GitHub App, so a user only ever logs in at GitHub.

| Path | What |
|---|---|
| `/.well-known/oauth-protected-resource/mcp` | protected-resource metadata (RFC 9728) |
| `/.well-known/oauth-authorization-server` | authorization-server metadata (RFC 8414), S256 only |
| `/register`, `/authorize`, `/token`, `/revoke` | registration (RFC 7591) and the OAuth endpoints |
| `/oauth/consent` | where the consent page posts: `/authorize` first shows the user which client asks, and only an approval goes on to GitHub |
| `/oauth/github/callback` | GitHub's redirect back to the server |
| `/mcp` | the MCP endpoint; requires a bearer token, answers `401` with a `WWW-Authenticate` pointing at the metadata otherwise |
| `/.well-known/openai-apps-challenge` | OpenAI's domain check, no token: the value of `NERA_MCP_OPENAI_CHALLENGE` as plain text, a 404 while it is unset |
| `/up` | health check for uptime monitoring, no token: `200 ok` while the token database can be read, `503 unavailable` otherwise; the header `X-Nera-Mcp-Version` names the running version in both cases |
| `/favicon.ico`, `/favicon.svg`, `/icon.png` | the Nera mark, no token, cached for a week; the consent page uses it as its tab icon, and the MCP handshake names the SVG and the PNG (512×512) in `serverInfo.icons`, so a client can show it for the connector |

Requirements: Node.js **22.13 or later** (for `node:sqlite`; the stdio mode stays on 22.12), a TLS proxy in front (nginx, Caddy) that serves the issuer over HTTPS, and a GitHub App with a client secret, its callback URL set to `<issuer>/oauth/github/callback` (expiring user tokens are recommended; the server refreshes them).

The configuration comes from the environment, so no secret shows up in the process list:

| Variable | What |
|---|---|
| `NERA_MCP_ISSUER` | the public origin, e.g. `https://mcp.example.org` (HTTPS; plain HTTP only for `localhost`) |
| `NERA_MCP_DB` | the SQLite file for clients and tokens, created with mode `0600`; back it up with `--backup` (below) |
| `NERA_MCP_TOKEN_KEY` | 32 bytes as base64 or hex that encrypt the GitHub tokens: `openssl rand -base64 32`. Losing it means every user signs in again |
| `NERA_MCP_GITHUB_CLIENT_ID` | the GitHub App's client ID |
| `NERA_MCP_GITHUB_CLIENT_SECRET` | the GitHub App's client secret |
| `NERA_MCP_IMPRINT_URL` | optional: the operator's imprint, linked on the consent page (HTTPS) |
| `NERA_MCP_PRIVACY_URL` | optional: the privacy policy for this service, linked on the consent page (HTTPS) |
| `NERA_MCP_TERMS_URL` | optional: the terms of use for this service, linked on the consent page (HTTPS) |
| `NERA_MCP_OPENAI_CHALLENGE` | optional: the token of OpenAI's domain check, served as plain text at `/.well-known/openai-apps-challenge`; unset, that path is a 404 |

The consent page shows a footer with a link for each of the three URLs that is set, and none when none is. With `NERA_MCP_TERMS_URL` set, the page also says above its buttons that approving accepts the terms of use, linking them. A value that is not an `https:` URL stops the server at start with a message naming the variable. The texts stay on the operator's own site, so changing them needs no new release. `NERA_MCP_OPENAI_CHALLENGE` is answered without a token and uncached, the token alone; one with spaces, line breaks or characters outside printable ASCII stops the server at start, naming the variable. Set it to the token OpenAI's platform dashboard shows when it verifies the server's domain.

```bash
nera-mcp --http --port 8080 --host 127.0.0.1 --trust-proxy loopback
```

-   `--port` (default `8080`, `0` picks a free one) and `--host` (default `127.0.0.1`, so only the proxy on the same machine reaches it).
-   `--trust-proxy` tells the server which proxies to believe for the client's address, which the rate limits on the OAuth endpoints count by: a number of hops (`1`) or addresses (`loopback`, `10.0.0.0/8`). Without it no proxy is trusted, and behind a proxy every client shares one limit.
-   A missing variable, a key of the wrong size or a taken port stop the server with exit code 1 and a message on stderr. `SIGTERM` lets running requests finish (up to 10 seconds), closes the database and exits 0.
-   Logs go to stderr and never contain a token, the key or the client secret. Our own access and refresh tokens are stored only as SHA-256 hashes (access tokens live 1 hour, refresh tokens 30 days and rotate on every use). An authorization code or refresh token sent a second time is refused and revokes every token of that sign-in, so the client has to connect again; the log gets one line naming the client id and the sign-in's grant id, never a token. A client revoking its refresh token at `/revoke` signs out that sign-in entirely (its access tokens stop working too); revoking an access token removes only that token. GitHub's tokens are stored AES-256-GCM-encrypted.

To upgrade, install an exact version (`npm install --save-exact @nera-static/mcp@<version>`) instead of a range, restart the server, and check that the new process answers: `curl -sI http://127.0.0.1:8080/up` names the running version in `X-Nera-Mcp-Version` (since 1.14.0), not the one on disk. To go back, install the earlier version the same way.

### Rate limits

-   `/mcp`: 120 requests a minute per signed-in user, shared by all of that user's tokens. Past it the server answers `429` with a `Retry-After` header and a JSON-RPC error; other users are unaffected. A request without a valid token gets its `401` first and counts against no one.
-   `/authorize`, `/token`, `/register`, `/revoke`: the MCP SDK's limits, per client address. Behind a proxy that address is only right with `--trust-proxy`.

### Behind nginx

The server listens on `127.0.0.1`; nginx terminates TLS for the issuer's host and passes everything on. Log no query strings: GitHub's redirect to `/oauth/github/callback` carries an authorization code in it, so the access log writes the path (`$uri`) instead of the request line (`$request`):

```nginx
# in the http block
log_format nera_mcp '$remote_addr [$time_local] "$request_method $uri" $status $body_bytes_sent';

# in the server block for the issuer's host (TLS configured as usual)
access_log /var/log/nginx/nera-mcp.access.log nera_mcp;

location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;    # /mcp may answer with an event stream
    proxy_read_timeout 120s;    # validate downloads a tarball first
}
```

If your nginx config answers `/favicon.ico` or `/favicon.svg` itself (Laravel Forge's default site config does, with `location = /favicon.ico { access_log off; log_not_found off; }`), replace those blocks with exact-match ones that `proxy_pass` to the server like `location /`: exact matches win over `location /`, so otherwise both paths stay a 404.

Start the server with `--trust-proxy loopback`, so the rate limits count by the address nginx passes on. nginx's error log still quotes the full request line when the server cannot be reached; keep it readable by the operator only.

### Backups

```bash
NERA_MCP_DB=/path/to/mcp.sqlite nera-mcp --backup /path/to/backups/mcp-$(date +%F).sqlite
```

`--backup <file>` writes a consistent copy of the database `NERA_MCP_DB` names (SQLite's `VACUUM INTO`), safe while the server runs, and exits: `0` on success, `1` with a message on stderr otherwise. The file must not exist yet (an existing one is never overwritten) and is created with mode `0600`; its folder must exist. It runs on its own, not together with `--http`, `--root` or the hosted options, and needs Node.js 22.13 or later like the hosted mode. Run it daily (cron or your host's scheduler) and delete old copies yourself, e.g. keep the last seven.

The copy holds what the database holds: hashes of our tokens and the GitHub tokens encrypted under `NERA_MCP_TOKEN_KEY`. `--backup` neither reads nor writes the key; keep it apart from the backups (in the server's environment or a password manager). Restoring a backup needs the same key: without it the stored GitHub tokens and client secrets cannot be decrypted.

### Data the hosted service keeps

What the server stores, for how long, and what it never stores. A privacy policy for a hosted service is written from this list.

In the database (`NERA_MCP_DB`):

-   **Per GitHub sign-in:** the GitHub account's numeric id and login, and the GitHub App's user access and refresh token with their expiry times, both tokens AES-256-GCM-encrypted under `NERA_MCP_TOKEN_KEY`. The row is deleted once no authorization code or token of ours names it any more, at most 30 days after the sign-in was last used (the lifetime of our refresh token).
-   **Our tokens:** SHA-256 hashes only, never the token, each with its grant id, client id, the GitHub account id, scopes and resource. Access tokens live 1 hour, refresh tokens 30 days, authorization codes 10 minutes.
-   **Started sign-ins:** the client's request (client id, redirect URI, PKCE challenge, state, scopes) and a hash of the consent cookie, for 10 minutes.
-   **Used codes and rotated refresh tokens:** their hash, grant id and client id, until they would have expired anyway, so a replay is recognised.
-   **Registered clients:** what an application sends when it registers itself (name, redirect URIs, grant types), its secret encrypted if it has one. These rows describe applications, not users, and are kept: there is no deregistration endpoint.

Expired rows and unused sign-ins are deleted when the server starts and every hour while it runs. Each backup (above) holds the database as it was that day, so with seven daily copies a deleted sign-in is gone from the last copy seven days later.

Elsewhere, and only for a while:

-   **In the browser:** the consent cookie `__Host-nera-consent` (HttpOnly, Secure), for 10 minutes at most.
-   **In memory:** the `/mcp` rate limit counts requests per GitHub account id for one minute; the OAuth endpoints' limits count per client address. Nothing of it is written to disk, and a restart forgets it.
-   **On disk during a call:** the hosted `validate` unpacks the site's repository and its theme into a temporary folder and removes it when the call ends, whatever happened. `add_plugin` does the same with copies of the site's `package.json`, lockfile and `config/app.yaml` and the plugin's package, and `create_site` with the new site's files and its starter. npm, which these two run, leaves no debug log behind. The other site tools read and write the repository through GitHub's API and keep nothing of it.
-   **In npm's cache:** `add_plugin`'s npm keeps what it downloaded from the npm registry (public packages and their metadata, no file of a site) in the home folder of the server's user (`~/.npm`), until the operator clears it. `create_site`'s npm keeps its cache in the call's temporary folder.
-   **On stderr:** failures, with a GitHub account id, a client id or a grant id at most; never a token, a code, the key, the client secret or a GitHub login. How long the log is kept is the operator's choice. The server writes no access log of its own; the proxy's (see "Behind nginx") is the operator's too.

Never stored: the content of a site beyond the call that reads or writes it, GitHub passwords (users sign in at GitHub itself), any of our tokens or codes in plain text, and client addresses in the database.

## License

MIT
