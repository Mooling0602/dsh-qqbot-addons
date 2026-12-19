# AGENTS.md

Rules for AI agents working on this repository. The Markdown and Git sections follow [oh-my-agents](https://github.com/Mooling0602/oh-my-agents) by Mooling0602.

## Project overview

dsh-qqbot-addons is a DeepSeek Harness (DSH) plugin bundle that adds session bridging, session creation and TTS voice replies on top of the official QQ bot plugin (`@tencent-connect/dsh-qqbot`). It does not replace or modify the official plugin; it reuses the official plugin's appId / appSecret / openid. The plugin is written in TypeScript and run directly by Node.js ≥ 22.18, so there is no build step.

## Workflow

Plan (read the source and docs), Workedit (write or edit files), then Apply (ask for one confirmation before running git operations or otherwise changing things outside the workspace). When older files or code conflict with these rules, change them only after the user confirms.

## Markdown

**DO NOT WRAP LINES** in Markdown documents, GitHub issues, PRs, release notes or commit messages. Let frontend renderers do the word wrap.

Follow the [.markdownlint.json](.markdownlint.json) in this repository (`MD024` with `siblings_only: true`, `MD013` disabled).

## Git commits

- Write commit messages in English using [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/).
- A commit message is a short key summary, not documentation. Keep it brief, do not wrap lines and do not repeat content that already lives in source code or docs.
- Always show the planned commit message to the user and let them review it before committing.

## Git operations

- Use SSH for GitHub. Commits are signed with the user's SSH key; run `fish -c ssh-auth` if the signing agent is not available.
- If the user can easily run `git push` themselves, prefer not to touch it. Before a commit is pushed everything can still be fixed locally, so ask the user before pushing every time.

## Code conventions

- Runtime code lives in `index.ts`, `src/` and `client.js` (client UI bundle). Keep imports explicit and dependencies declared in `package.json`; `@deepseek-ai/cosmokit` and `@deepseek-ai/schemastery` are runtime dependencies, `typescript` is a dev dependency only.
- Never commit real QQ credentials or identifiers (appId, appSecret, openid, real session ids, personal paths). Tests must use fixtures and temporary directories via `DSH_HOME`, `DSH_PROFILE` and `DSH_QQBOT_HOME`; never read the developer's real `~/.dsh` or `~/.dsh-qqbot` in tests.
- Editable `Config` fields are declared `.volatile()` and the host passes Cordis Volatile references (not plain values) to `apply`. Always read config through `liveConfig()` in `src/config.ts`; do not spread the raw config object.
- The client config form must use the official `@deepseek-ai/dsh-client-ui-primitives` components (`SettingsFormModel`, `SettingsForm`, `SettingsValueField`, `Switch`, `settingsNumberField`, `settingsTextField`). Do not invent custom styles or class prefixes; only reuse the layout pattern from official plugins. `SettingsFormModel` only supports top-level fields, so keep the flattening adapter in `client.js` in sync with `FIELDS`.
- Keep `locale/zh.json` and `locale/en.json` in sync when adding or changing tools, field labels or descriptions.
- New runtime files must be added to `files` in `package.json`; `README.md` (config table and feature notes) should be updated when behavior or config fields change.
- License is MIT (see `LICENSE`).

## Checks before committing

Run `npm test`, `npm run test:client` and `npm run typecheck`. All three must pass. The smoke tests are offline: they fake the host context and HTTP calls, and must never send real QQ messages.
