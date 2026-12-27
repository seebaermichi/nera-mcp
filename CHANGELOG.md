# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.15.4] - 2026-12-27

### Changed

-   The deploy workflow `create_site` commits fetches the site's whole git history without the old file contents, as `nera publish` of `@nera-static/nera` 1.40.0 writes it, so `lastmod_from_git` of `@nera-static/plugin-sitemap` works on a site made here. Existing sites keep their workflow.
-   The floor of `@nera-static/nera` is `^1.40.0` (before, `^1.38.0`).

## [1.15.3] - 2026-12-27

### Changed

-   Hosted mode: the npm of `create_site` gets no environment variable of the server but `PATH` (no proxy settings either) and reads no `.npmrc`. Its cache lies in the call's temporary folder, so it leaves nothing in `~/.npm`.
-   The floors of `@nera-static/nera` and `@nera-static/plugin-utils` are `^1.38.0` and `^1.17.0` (before, `^1.37.0` and `^1.14.0`), whose limits for npm and helpers for ending processes the server uses.

### Fixed

-   Hosted mode: `create_site` and `add_plugin` give npm at most 60 seconds to resolve the lockfile, then stop it with everything it started. Before, an npm registry that did not answer could keep the call, and the user's next one, waiting for minutes. The error says to wait and call again; when npm fails by itself, it carries npm's own reason, without the path of its debug log on the server.

## [1.15.2] - 2026-12-26

### Fixed

-   `create_site`, local and hosted: the result's text ends with the starter's first steps, word for word. Before, it only pointed at `firstSteps` in the structured result, so a client that hands the model only the text (claude.ai) never showed them. `firstSteps` itself is unchanged.
-   The texts of `get_site`, `read_page`, `validate`, `list_starters`, `list_themes` and `list_plugins`, local and hosted, and of the local `build` (`validate` and `build` when there are findings) end with the data they return, as JSON: the page list, the page's body, the findings, the entries with their `variants`. Before, only the structured result had it. The structured results are unchanged.

## [1.15.1] - 2026-12-26

### Changed

-   The floor of `@nera-static/nera` is `^1.37.0` (before, `^1.36.0`), whose `isValidRepoName` and `GITHUB_APP_INSTALL_PAGE` the hosted `create_site` uses.

### Fixed

-   Hosted mode: `create_site` refuses a name GitHub does not take (ending in `.git`, or over 100 characters) at once. Before, the same error came only after npm had made the site's files.

## [1.15.0] - 2026-12-26

### Added

-   Hosted mode: `add_plugin` adds an official Nera plugin to a site in a GitHub repository, as one commit on the draft branch `nera-draft`: the dependency in `package.json` with the updated `package-lock.json`, the plugin's default config when the site has none, and its templates when it ships any and the site has none. Nothing is installed on the server and no package code runs; npm reaches `registry.npmjs.org` only. The commit goes onto exactly the commit the files were made from, so a site that changed meanwhile gets an error and no commit. Needs `npm` and `tar` on the server's PATH.

### Changed

-   Hosted mode: the server's instructions, `list_plugins` and `write_file`'s refusal of `node_modules/` name `add_plugin`, where they said that the server installs no plugin or to edit `package.json` by hand.
-   The floor of `@nera-static/nera` is `^1.36.0` (before, `^1.35.1`), whose `pluginFiles` the hosted `add_plugin` calls.

### Fixed

-   Hosted mode: the npm that `create_site` runs writes no debug log any more. It kept the new site's name and dependencies in the home folder of the server's user (`~/.npm/_logs`) after the call.

## [1.14.0] - 2026-12-25

### Added

-   Hosted mode: `/up` names the running version in the response header `X-Nera-Mcp-Version`, on `200` and on `503`, so an upgrade can be checked from outside. The body is unchanged (`ok` or `unavailable`).

## [1.13.0] - 2026-12-25

### Changed

-   The floors of `@nera-static/core` and `@nera-static/validate` are `^4.24.0` and `^1.16.0` (before, `^4.22.0` and `^1.13.0`).
-   `validate`, hosted and local, reports four new rules of the validator. `folder-type` (error) names a `folders.<key>` in `config/app.yaml` that is no string (`views:` left empty, a number, a list) at its line; before, the tool failed with Node's raw `TypeError` for `views` and `pages` and reported nothing for the other keys. `cms-yaml-unreadable`, `cms-yaml-ignored` and `cms-yaml-layout-missing` (warnings) report what Nera Pro ignores in the optional `config/cms.yaml` (https://nera.js.org/docs/cms-yaml.html). A site without either problem gets the same findings as before.
-   The local `build` refuses a `folders.<key>` that is no string with a message that names the key, where it used to end in a `TypeError` or pass over the value, when it runs the server's own `@nera-static/nera`; a site that has its own installed gets this with its next `npm update`. The output check (`check: true`) has no new rules.
-   The other tools that look up a site's folders (`get_site`, the page tools, the local `add_plugin`) use the default folder in place of such a value, where they used to fail or take the value as it stands.
-   The hosted `validate` reports a `theme` that names no theme package inside the repository as one `path-outside-root` error at the `theme:` line, together with the site's other findings (it passes the validator `trustPackageTheme: false`). Before, a `theme` that is neither a package name nor a local folder, and a theme package found outside the checkout, ended the tool with an error and no findings; a theme the site does not depend on was `theme-unresolved`. The local `validate` is unchanged: a linked or hoisted theme package keeps working there.

## [1.12.0] - 2026-12-11

### Changed

-   Every tool description, hosted and local, now only states what the tool does and returns: none tells the model what to call before or after it, or what to ask or tell the user ("Call get_site first", "Afterwards call validate, then publish", "say so to the user before calling it"). Anthropic's connector directory asks submitters to confirm that tool descriptions hold no instructions about model behaviour or other tools. The same guidance now lives in the server's `instructions` (the order of the tools, telling the user before `create_site` that the site is public at once, asking for its name and look) and in the tools' results, which keep naming the next step. Parameter descriptions of `create_site`'s `starter`, `variant` and `theme` no longer tell the model to ask the user.

## [1.11.1] - 2026-12-11

### Fixed

-   Every tool, hosted and local, carries its `title` in `annotations.title` too, not only as the tool's own `title`. Anthropic's connector directory reads the title from the annotations alone and flagged all 14 hosted tools with "Missing title annotation"; a directory listing now shows each tool by its title instead of its name.

## [1.11.0] - 2026-12-11

### Added

-   Hosted mode: the optional environment variable `NERA_MCP_OPENAI_CHALLENGE` holds the token of OpenAI's domain check, which the server answers at `/.well-known/openai-apps-challenge` as uncached plain text, the token alone, without authentication. Unset, that path is a 404. A token with spaces, line breaks or characters outside printable ASCII stops the server at start with a message naming the variable.
-   `npm run openai-plugin` builds `dist/nera-openai-plugin-<version>.zip` for OpenAI's plugin directory (Agent Plugins format: `plugin.json` with the listing texts and the review test cases, `mcp.json` naming the hosted server at `https://mcp.nera-pro.app/mcp` with OAuth and dynamic client registration, and the icon). Its sources live in `directory/openai/`; the ZIP is not part of the npm package.

### Changed

-   Hosted mode: every tool states `readOnlyHint`, `destructiveHint` and `openWorldHint` as explicit booleans next to its `title`, as Anthropic's and OpenAI's connector directories check them. `list_sites`, `get_site`, `read_page`, `read_file`, `validate` and `preview` are read-only; `write_page`, `write_file` and `delete_page` are destructive (they overwrite or delete a file on the draft); `create_site` is not destructive (it refuses an existing name) but open-world (it makes a public repository and site); `publish` is destructive and open-world (it replaces the live site). Clients that honour `destructiveHint` now ask for confirmation before each `write_page` and `write_file`, as they already did for `delete_page`.
-   `list_starters`, `list_themes` and `list_plugins` also state `destructiveHint: false`, on the local server too.
-   Local server: every tool states the three hints as explicit booleans too. `list_sites`, `get_site`, `read_page`, `read_file` and `validate` are read-only; `write_page`, `write_file` and `delete_page` are destructive (they overwrite or delete a file); `publish` is destructive and open-world (it replaces the live site). `create_site` is neither read-only nor destructive and closed-world (it makes a new folder on this computer and refuses an existing one); `build` is neither read-only nor destructive (it rewrites only the output folder `public/`, which every build replaces); `preview` is not read-only (it starts a local server process) and not destructive; `add_plugin` is not destructive (it adds files and keeps a site's existing configuration and templates) but open-world (it installs from npm). Clients that honour `destructiveHint` now ask for confirmation before each `write_page`, `write_file` and `publish`, as they already did for `delete_page`.
-   README: the new section "Use it in claude.ai and ChatGPT" tells a user how to connect the public hosted server at `https://mcp.nera-pro.app/mcp` (the connector URL, the GitHub sign-in and the Nera Static GitHub App, draft and publish); the hosted mode's section no longer says there is no public service, and documents the tools' hints and `NERA_MCP_OPENAI_CHALLENGE`.

### Fixed

-   Hosted mode: `list_sites` and every other site tool failed with "is not a GitHub repository name" as soon as the Nera Static GitHub App could reach a repository whose name starts with a dot, such as `.github` (an installation on "All repositories" of an account that has one). Only `.`, `..` and `.git` are refused as a name now.

## [1.10.0] - 2026-12-11

### Added

-   Hosted mode: `create_site` makes a new Nera site without a computer. One call creates a public GitHub repository on the signed-in user's account, switches GitHub Pages on and commits the site in one commit on `main`: the files `nera new` writes (with `AGENTS.md`, `CLAUDE.md` and `package-lock.json`), `config/app.yaml` with the `base_path` of the site's address, `config/publish.yaml` and the deploy workflow. That commit starts the first deploy, so the site is public a minute or two later, for anyone, with the starter's sample pages as they are; the tool's description, its result and the server's instructions say so. Input: `name` (the repository's and the package's name), and optionally `starter` (an official starter by name, e.g. `blog`, or as `@nera-static/starter-blog`; left out, the minimal site), `variant` (one look of a starter that has several), `title` and `lang`. Result: `site` (`owner/name`, for every other tool), `url` (the address GitHub Pages serves the site at), `repository` (its page on GitHub), `commit`, `firstSteps` (the starter's, or null) and `log`.
-   Hosted mode: `create_site` takes official starters only (another package, a GitHub repository or a path is refused before anything runs), publishes to GitHub Pages only and creates public repositories only. An account whose default branch is not `main` gets it renamed to `main`. One `create_site` runs per user at a time. When the site's files cannot be made, nothing is created on GitHub; when something fails after the repository exists, the error names the repository, which is never deleted by the tool; when GitHub no longer accepts the sign-in at that point, it also says how to sign in again.
-   Hosted mode: the prompts `new_business_website` (arguments `business`, `name`) and `new_blog` (arguments `topic`, `name`), worded for the hosted tools: `list_starters`, `create_site` with the repository `name`, the sample pages rewritten with `write_page`, then `validate` and `publish`. The hosted server now offers four prompts.

### Changed

-   Hosted mode: `list_starters`, `list_themes` and `list_plugins` describe themselves for the hosted `create_site`: official starters only, no `theme` input, and no `add_plugin`, which the hosted server does not have. The local server's texts are unchanged.
-   Hosted mode: `list_sites` without a site points to `create_site` for a new site, next to granting the GitHub App access to an existing one.
-   `@nera-static/nera` is required at `^1.35.1` (before `^1.34.0`): it exports the pieces that create a site without a folder (`siteFiles`, `createRepository`, `enablePages`, `appConfigWithBasePath`).
-   Hosted mode: an error GitHub answers with now also names GitHub's reasons in brackets when it sends any, e.g. `Validation Failed (name already exists on this account)`.

## [1.9.0] - 2026-12-11

### Changed

-   Hosted mode: `validate` calls `validateSite` of `@nera-static/validate` itself, and names the checkout as the validator's `root`, so the validator opens no file outside the checkout. The checkout's own pre-check of these paths is gone.
-   Hosted mode: a `folders.<key>`, a local `theme:`, a page's `layout:` or a Pug `include`/`extends` that leaves the repository is now a finding of a normal `validate` result (`ok: false`, one record with the rule `path-outside-root`, an error at the file and line where the path is set) instead of a tool error (`isError`). The record's shape and the tool's input are unchanged, and the message reads the same whether the target exists or not. Still tool errors: a `theme:` that is neither a package name nor a local folder, and a theme package found outside the repository (in a `node_modules` above the checkout).
-   `@nera-static/validate` is a direct dependency at `^1.13.0` (before, it came with `@nera-static/nera`), and the floors of `@nera-static/core` and `@nera-static/plugin-utils` are `^4.22.0` and `^1.14.0`, which validate 1.13.0 needs.
-   The local `validate`, and the check `build` runs, report the new rule `path-outside-root` (error) for a site that reaches outside its own folder: a `layout`, an `include`/`extends`, a local theme, a configured folder or a symbolic link that leads out is no longer read. That is validate 1.13.0's default (`root` is the site folder); a theme package Node finds above the site, such as a linked or hoisted one, keeps working.

## [1.8.1] - 2026-12-11

### Changed

-   README, "Behind nginx": a config that answers `/favicon.ico` or `/favicon.svg` itself (Laravel Forge's default does) needs exact-match blocks that pass both paths to the server, or they stay a 404.

## [1.8.0] - 2026-12-10

### Added

-   Hosted mode: the Nera mark is served without a token at `/favicon.ico`, `/favicon.svg` (both the ones of nera.js.org) and `/icon.png` (512×512, the plugin icon), cached for a week. Before, every icon path was a 404, so a client such as claude.ai showed some other logo for the connector.
-   Hosted mode: the MCP handshake names the mark in `serverInfo.icons`, as absolute URLs on the issuer: `<issuer>/favicon.svg` (`image/svg+xml`, `any`) and `<issuer>/icon.png` (`image/png`, `512x512`). `createHostedServer()` takes the optional `issuer` for it; without one, and in the stdio mode, the handshake names no icons.
-   Hosted mode: the consent page links `/favicon.svg` and `/favicon.ico` as its tab icon; its Content-Security-Policy gains `img-src 'self'` for them and nothing else.
-   README: the hosted path table lists the three icon routes.

## [1.7.0] - 2026-12-10

### Added

-   Hosted mode: the consent page links the operator's imprint, privacy policy and terms of use in a footer, from the optional environment variables `NERA_MCP_IMPRINT_URL`, `NERA_MCP_PRIVACY_URL` and `NERA_MCP_TERMS_URL`. Only the ones set are shown, and no footer when none is. A value that is not an `https:` URL stops the server at start with a message naming the variable. `createHostedApp()` takes them as the optional `legal: { imprint, privacy, terms }` and refuses one that is not `https:`.
-   Hosted mode: with `NERA_MCP_TERMS_URL` set, the consent page says above its buttons "By approving, you accept the terms of use.", with "terms of use" linking that URL, so approving accepts the terms. Without it the page has no such sentence.
-   README: "Data the hosted service keeps" lists what the hosted mode stores, for how long, and what it never stores, as the source for a hosted service's privacy policy; the operator table names the three new variables.

### Changed

-   Hosted mode: a GitHub sign-in (the login and its encrypted GitHub tokens) is deleted once no authorization code or token of ours names it any more, so it is kept at most as long as the grant's last refresh token (30 days after the last use). The purge of expired rows and unused sign-ins now runs every hour while the server runs, not only when it starts.

## [1.6.0] - 2026-12-10

### Added

-   Hosted mode: `/mcp` is rate-limited per signed-in user, 120 requests a minute shared by all of that user's tokens. A request past the limit is answered with HTTP 429, a `Retry-After` header and a JSON-RPC error (code `-32000`); other users are unaffected. The limiter runs after the bearer check, so a request without a valid token still gets the 401 and takes no one's budget. `/authorize`, `/token`, `/register` and `/revoke` keep the MCP SDK's limits per address (behind a proxy, set `--trust-proxy`).
-   Hosted mode: `GET /up` for uptime monitoring. It needs no token and answers `200 ok` while the token database can be read, `503 unavailable` (and a line on stderr) when it cannot.
-   `nera-mcp --backup <file>` writes a consistent copy of the hosted mode's token database (`NERA_MCP_DB`) with SQLite's `VACUUM INTO`, safe while the server runs, and exits 0 (1 with a message on stderr on failure). The file must not exist yet and is created with mode `0600`; the token key is neither read nor written. It runs on its own (refused together with `--http`, `--root` or the hosted options) and needs Node 22.13 or later, like the hosted mode.
-   README: the operator section names `/up`, the rate limits, `--backup` and an nginx configuration that logs no query strings.

### Changed

-   `express-rate-limit` is a direct dependency (^8.7.6), the major the MCP SDK already brought in.

## [1.5.0] - 2026-12-08

### Added

-   `create_site` takes an optional `variant`: one look of a starter that comes in several (e.g. `business`), passed as given to `@nera-static/nera`'s `createSite`. Left out, the site gets the starter's default look; the server never prompts for one. An unknown look, a `variant` without `starter` or a starter without looks is reported as a `Creating the site failed: …` error.
-   `list_starters` (and the `nera://catalog/starters` resource, local and hosted) carries `variants: [{ id, label }]` on the entries of starters that come in several looks. The `new_business_website` prompt tells the assistant to show these looks, ask the user which one fits and pass its `id` as `variant`.

### Changed

-   `@nera-static/nera` is required at ^1.34.0, the release whose `createSite` takes `variant` and whose starter catalog lists `variants`.

## [1.4.2] - 2026-12-06

### Changed

-   The hosted mode takes two more values from their source instead of local copies: the folders `get_site` and the other hosted tools use are computed by `@nera-static/core`'s `computeFolders` against the repository's tree (no temporary folder on the server any more), and the deploy workflow's path comes from `@nera-static/nera`'s `DEPLOY_WORKFLOW_PATH`. `@nera-static/core` is required at ^4.21.0 and `@nera-static/nera` at ^1.32.0. Tool names, input schemas, result shapes, resources and prompts are unchanged.

## [1.4.1] - 2026-11-28

### Fixed

-   `read_page` and `write_page`, local and hosted, split a page into frontmatter and body exactly as the build does: a lone carriage return counts as a line break, and a first line with text after `---` is no frontmatter fence. An unquoted date in the frontmatter (`date: 2026-11-28`) is read back as the text that was written.
-   The hosted `validate` reads pages the way `@nera-static/validate` does: merge keys (`<<`) in a page's frontmatter resolve, an unclosed fence is no frontmatter, pages in dot folders (e.g. `pages/.drafts/`) are skipped, and a folder whose name starts with `..` (e.g. `..pages`) counts as inside the repository.
-   `list_sites` and the hosted `list_sites` sort by code unit, so the order is the same on every machine instead of depending on the locale.
-   A hosted file path with a DEL or C1 control character is refused like one with any other control character, as its message already said.

### Changed

-   The generic helpers (path containment, frontmatter splitting, package names, sorting, version floors, HTML escaping, the server's own version) come from `@nera-static/plugin-utils` 1.9.0 instead of local copies, and `@nera-static/nera` is required at ^1.31.0. Tool names, input schemas, result shapes, resources and prompts are unchanged.
-   The repository is linted with `@nera-static/stan` and tested on `@nera-static/test-utils` (development only).

## [1.4.0] - 2026-11-23

### Added

-   A hosted mode, `nera-mcp --http [--port] [--host] [--trust-proxy]`, for MCP clients that cannot start a local process (claude.ai, ChatGPT). It is an OAuth 2.1 authorization server with protected-resource metadata (RFC 9728), authorization-server metadata (RFC 8414, S256 PKCE only), dynamic client registration (RFC 7591) and rotating refresh tokens (an authorization code or refresh token sent a second time revokes every token of that sign-in and logs one line naming the client id and grant id, never a token), and token revocation (RFC 7009: revoking a refresh token revokes every token of its sign-in, revoking an access token only that token), in front of a stateless Streamable HTTP endpoint at `/mcp` that requires a bearer token issued for it (an `/authorize` request without `resource` is bound to `/mcp`, one naming another resource is refused with `invalid_target`). The sign-in is delegated to a GitHub App, after a consent page that shows the user which client asks. Besides the catalog tools (`list_starters`, `list_themes`, `list_plugins`), the hosted server offers the site tools below, acting as the signed-in GitHub user.
-   Hosted site tools that work on the user's GitHub repositories, the repository being the working copy: `list_sites` (the repositories the GitHub App reaches with the user's token whose `package.json` depends on `@nera-static/nera`; a site is `owner/name`, and every tool refuses a repository outside that list), `get_site`, `read_page` and `read_file`. Reads come from the draft branch `nera-draft` while it exists, else from `main`. Paths are relative to the repository, and `..`, absolute paths, backslashes, symbolic links, `.git` and files that can hold secrets (`.env*`, `.npmrc`) are refused.
-   Hosted `write_page`, `write_file` and `delete_page`: each call makes exactly one commit, with the message the model passes (a required `message` input), on the draft branch `nera-draft`, which the first write creates from `main`. `write_page` keeps the local rules (frontmatter must contain `layout`, comments of unchanged keys are kept); `write_file` refuses `node_modules` and the output folder, and sends pages to `write_page`. A commit that loses a race against another push is made once more on the new head, then reported as an error.
-   Hosted `validate` on a temporary checkout of the draft (or of `main`): the repository's tarball (at most 50 MB, at most 200 MB unpacked) is unpacked with the system `tar`, every symbolic link is deleted, a configuration, a page `layout` or a Pug `include`/`extends` that leaves the checkout is refused, and the records come back exactly as `validate()` of `@nera-static/nera` returns them. No npm runs and no code of the site or its theme is executed: when `config/app.yaml` names a theme package, only that package is downloaded from `https://registry.npmjs.org/` (the version pinned in the lockfile, else the highest match of the `package.json` range or tag; no dependencies, no redirects, at most 20 MB). The checkout is deleted afterwards, whatever happened, and each user runs one at a time. There is no hosted `build`: it would run the site's local plugins on the server; the site's own GitHub Actions run builds it.
-   Hosted `publish`: merges `nera-draft` into `main` in one push (a fast-forward, or a merge commit with an optional `message` when `main` moved) and deletes the draft, so the site's deploy workflow (`.github/workflows/deploy.yml`, run on pushes to `main` only) builds and deploys once per batch of changes, which spares Netlify's build credits. It returns the merge commit, the deploy run of that push (status, conclusion, address) and the address the site is served at (GitHub Pages, else `origin` in `config/app.yaml`). A merge conflict is an error that says to merge the draft on GitHub. Without unpublished commits nothing is pushed, so no deploy is started, and the latest run is reported.
-   Hosted `preview`: the address the site is served at, the latest deploy run and the number of unpublished commits on `nera-draft`.
-   A `publish` whose changes another call put live first (it finds `main` already at the draft, or nothing left to merge) reports `published: false` and says so, instead of a push it did not make.
-   A hosted write keeps an existing file's git mode (an executable script stays executable); a new file is a regular file.
-   The hosted server offers the resources `nera://docs/llms-full.txt` and `nera://catalog/{starters,themes,plugins}`, the same as the stdio mode, and with a signed-in user the prompts `add_page` and `put_site_online`, worded for write_page → validate → publish. A site's `AGENTS.md` is read with `read_file` there.
-   No tool result, error message or log line carries the user's GitHub token.
-   The hosted mode is configured by `NERA_MCP_ISSUER`, `NERA_MCP_DB`, `NERA_MCP_TOKEN_KEY`, `NERA_MCP_GITHUB_CLIENT_ID` and `NERA_MCP_GITHUB_CLIENT_SECRET`, and stops with exit code 1 and a message naming what is missing or wrong (never a value). It keeps its state in one SQLite file (`node:sqlite`, so it needs Node 22.13 or later; the stdio mode stays on 22.12): our tokens only as SHA-256 hashes, GitHub's tokens AES-256-GCM-encrypted. Its logs go to stderr and never carry a token, the key or the client secret; `SIGTERM` lets running requests finish, closes the database and exits 0.
-   `express` as a dependency, for the SDK's OAuth router the hosted mode is built on; the stdio mode does not load it.
-   `semver` as a dependency, to pick the theme version the hosted `validate` downloads.

### Changed

-   The stdio mode refuses `--port`, `--host` and `--trust-proxy` without `--http`, and the hosted mode refuses `--root`, each with a message saying which mode the option belongs to. `--root` stays required for the stdio mode, which is otherwise unchanged.

## [1.3.1] - 2026-11-21

### Changed

-   `preview` no longer promises that the page in the browser updates by itself: its description and its result text say the site rebuilds after every change and that the user may need to reload the page to see it. Its inputs and result shape are unchanged.

## [1.3.0] - 2026-11-19

### Changed

-   `publish` learns that `nera publish` waits for the user (the GitHub sign-in code, the app installation, the Netlify authorization) and that the step is done from the CLI's JSON event lines on stderr instead of matching its human log lines, so a change in the CLI's wording no longer breaks it. An event still counts only for a known step, an `https://` page on that step's host and, for the GitHub sign-in, a code of the user-code shape. Its inputs and result shape are unchanged, and the last progress line it reports never shows an event line.
-   `publish` refuses a site whose own `@nera-static/nera` is older than 1.27.0 (or whose version cannot be read) before it starts anything, with a hint to run `npm update` in the site: an older CLI writes no event lines, so the sign-in code would never reach the assistant. A publish already running is still reported.
-   Requires `@nera-static/nera` ^1.27.0 (was ^1.26.0), the first release whose `publish --json` writes the event lines.

## [1.2.1] - 2026-11-19

### Changed

-   `add_plugin` installs the plugin with `addPlugin()` from `@nera-static/nera` inside the server instead of running `npm install`, its own config copy and the package's template script itself. Its inputs, refusals and result shape are unchanged; the result's `log` holds `addPlugin`'s progress lines, while npm's and the template script's output goes to the server's log (stderr). Cancelling the call stops the running command, and with `NERA_MCP_RUNTIME=bundled` it gets the same environment as every other command.
-   `add_plugin` refuses a config folder or `config/<name>.yaml` that is a symbolic link out of the site before anything is installed.
-   Requires `@nera-static/nera` ^1.26.0 (was ^1.25.0), the first release with `addPlugin`.

### Fixed

-   `add_plugin` accepts `plugin-<name>` (e.g. `plugin-tags`) like the CLI; it used to ask npm for `@nera-static/plugin-plugin-tags`.

## [1.2.0] - 2026-11-18

### Added

-   `create_site` returns the starter's `## First steps` (from its README) as `firstSteps`, `null` without a starter, and its text points to them.

### Changed

-   `create_site` creates and installs the site with `createSite()` from `@nera-static/nera` inside the server instead of spawning `nera new`. Cancelling the call stops the install and removes the new folder again; npm's output goes to the server's log (stderr). Its inputs, checks and result shape are unchanged.
-   `list_starters`, `list_themes`, `list_plugins` and the `nera://catalog/*` resources come from `listCatalog()` of `@nera-static/nera` instead of the server's own registry search. Offline, the starters fall back to the official list the CLI bundles; themes and plugins still report the registry error.
-   `validate` calls `validate()` from `@nera-static/nera`, so it runs the validator version the CLI pins; its records are unchanged. `@nera-static/validate` is no longer a direct dependency.
-   With `NERA_MCP_RUNTIME=bundled` (the Desktop extension), `create_site` hands `createSite` the same environment as every other command, shim folder first on the PATH, so its starter download and `npm install` find the bundled `npm`.
-   Requires `@nera-static/nera` ^1.25.0 (was ^1.23.0), the first release whose `createSite` installs without blocking and takes `signal` and `env`.

## [1.1.0] - 2026-11-18

### Added

-   A Claude Desktop extension, `nera-mcp-<version>.mcpb`, attached to every GitHub Release: double-click to install, pick the sites folder in its settings. It runs on the Node that ships with Claude Desktop and brings npm itself, so no Node.js installation is needed. `npm run mcpb` builds it; its manifest is made from `package.json` and lists the tools and prompts the server registers.
-   `NERA_MCP_RUNTIME=bundled` (set by the extension): every command the server starts finds `node`, `npm` and `npx` through a shim folder first on its PATH, even with no Node on the system PATH. Without the variable nothing changes.
-   A Claude Code plugin with the Nera skill (copied from `@nera-static/nera`) and the server, and a marketplace in this repository: `claude plugin marketplace add seebaermichi/nera-mcp`, then `claude plugin install nera@nera`. It asks for the sites folder when it is enabled and starts the server at the plugin's own version.
-   A 512×512 Nera icon (the favicon mark of nera.js.org) for the Desktop extension and the Claude Code plugin.

## [1.0.1] - 2026-11-18

### Added

-   `mcpName` (`io.github.seebaermichi/nera-mcp`) in `package.json`, which the official MCP Registry uses to verify that a server listing belongs to this npm package.

## [1.0.0] - 2026-11-18

### Added

-   A local MCP server for Nera over stdio: `npx -y @nera-static/mcp --root <folder>`. Only JSON-RPC goes to stdout; logs go to stderr. `--root` is required and must be an existing folder; a missing or invalid one exits with code 1 and a message on stderr. SIGINT, SIGTERM and the client closing stdin stop the running previews and publishes, then the server.
-   The root guard: every path a tool or resource takes is resolved, followed through symlinks and must stay inside `--root`; `..`, an absolute path outside it and a symlink leading out are refused with an error that says what to pass instead.
-   Tools `list_sites` and `get_site` (the site model from `@nera-static/core`), `read_page`, `write_page` (refuses frontmatter without `layout`; YAML written through `yaml`, comments kept) and `delete_page`, `read_file` and `write_file`.
-   Tools `create_site` (`nera new`), `build` (`nera build --json`, optionally `--check`), `validate` (`validateSite()` from `@nera-static/validate`, its `{ file, line, severity, rule, message }` records unchanged) and `add_plugin` (`@nera-static/plugin-*` only: install, default config, templates). Commands run through the site's own `@nera-static/nera` when it has one, without a shell and with their output captured; a cancelled call or a closed server stops them with everything they started (their process group on POSIX, `taskkill /T /F` on Windows).
-   Tools `preview` (`nera dev` on a free port, returns the local URL, `stop: true` stops it) and `publish` (`nera publish --yes --json` in the background: returns the GitHub sign-in code and page, the app installation or Netlify authorization step, then the live URL).
-   Tools `list_starters`, `list_themes` and `list_plugins`, from the npm registry by keyword, official `@nera-static` packages first.
-   Resources `nera://docs/llms-full.txt` (the nera.js.org documentation, bundled on `prepack`), `nera://catalog/{starters,themes,plugins}` and each site's `AGENTS.md` (`nera://site/{site}/AGENTS.md`).
-   Prompts `new_business_website`, `new_blog`, `add_page` and `put_site_online`.
