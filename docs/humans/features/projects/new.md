# Creating a project and keeping its SDK

Synced with docs/agents on 2026-12-07

A Dopame app is a web project: HTML, CSS and JS in any framework, optionally with a Bun or Node.js backend, plus an `acde.config.jsonc` that names the app and the capabilities it needs. A **desktop** is the same kind of project with `"type": "desktop"`: its page is the desktop itself, it can hold apps and background services. `acde new` starts either.

## acde new

```sh
acde new my-app                                  # asks for what is missing
acde new shop --template react --pm pnpm --yes   # asks nothing
```

In a terminal it asks, one question at a time: the folder (default `my-app`), app or desktop, the template, the name shown on the window, a backend (html template only), whether to install the dependencies, and whether to start a git repository (only when the folder is not in one already and git is there). Ctrl+C stops with exit code 3. Outside a terminal it asks nothing: the folder is required, the template is html, nothing is installed and no repository is made.

| Option | Meaning | Default |
| --- | --- | --- |
| `--template` | `html`, `desktop`, the Vite family `react`, `vue`, `svelte`, `solid`, `preact`, `vanilla`, or `next`, `nuxt`, `sveltekit`, `astro` | `html` |
| `--id` | the app id | from the folder name; a name with letters or digits outside ASCII (`记账本 Ledger`) needs `--id` |
| `--label` | the window title | the folder name |
| `--backend` | add a `server.ts` backend (html and the Vite templates) | no |
| `--pm` | `bun`, `npm`, `pnpm`, `yarn` | the one running acde; in a terminal it asks when both Bun and Node are there |
| `--no-install` | skip the dependency install | |
| `--git` | start a git repository | |
| `--yes` | take every default | |

**Templates**:

- `html` and `desktop` are acde's own: an `index.html`, a small script and a minimal translation setup (English and Chinese texts in `src/locales/`, the language picked from the system's), with comments in English.
- The framework templates run the framework's own scaffolder at its newest version (`create-vite`, `create-next-app`, …) through your package manager, then add an `acde.config.jsonc` and `.acde/` to `.gitignore`. Their sentences about "save to test HMR" are changed to "save to reload the page", because `acde dev` rebuilds and reloads the page on save instead of hot module replacement.
- The app templates already list every capability field (empty, with a comment), so a new project starts even without a window and is ready to grow.

**Package manager and runtime**: a project runs on Bun when its package manager is bun, and on Node.js with npm, pnpm or yarn. acde records it as `packageManager` in `package.json`; later commands follow the lockfile or that field, and switch to the project's runtime when they were started on the other one. Yarn projects get `nodeLinker: node-modules` (Plug'n'Play hides dependencies from the build tools).

**Scripts**: acde's own templates get `dev`, `build` and `check` scripts that call `acde`; framework templates keep their own scripts and get `acde:dev`, `acde:build`, `acde:check` beside them. The scripts call the `acde` on PATH: the project has no `acde` dependency. The single-page Vite templates (React, Vue, Svelte, Solid, Preact, Vanilla) also get `acde.vite.ts` in their Vite config, so their own `dev` and `build` load pages that import `acde:` (the calls fail outside acde); SvelteKit, Astro, Nuxt and Next render pages on a server too, so import `acde:` there only in code that runs in the page. TypeScript projects get `src/acde-env.d.ts`, so the editor and `tsc` know the `acde:` modules, and the README starts with how to run the app in acde.

**When a step fails**: if laying out the files or the scaffolder fails, the half-made project is removed (a folder acde created is deleted; an empty folder you gave is emptied, keeping `.git`). If installing the dependencies fails, the project stays and acde says which command to run once the cause is fixed.

The config's JSON Schema is copied into the project as `acde.config.schema.json`, so editors complete and check the fields. It does not update itself when acde updates.

## The SDK in the project

`@acde/api` holds the type declarations for the config, the `acde:` modules and the window and desktop APIs (about 200 KB, types only). The project does not get it from npm: `acde new` copies the SDK of this acde (or the one `--sdk DIR` names) into the project's `.acde-sdk/` folder and depends on it as `file:./.acde-sdk`. Commit that folder: the project then installs on another machine and in CI without acde.

```sh
acde sdk           # the SDK the project uses, and the one this acde pairs with
acde sdk update    # copy this acde's SDK into .acde-sdk/ and reinstall
```

`acde check`, `acde doctor` and the start of `acde dev` warn when the project's SDK is not this acde's: another path, an older tarball address, an absolute path that works only on one machine, a different version, or a different version actually installed in `node_modules`. The warning says the command that fixes it.

`acde sdk update` is careful: it first checks everything that could fail (reading `package.json`, finding the package manager), remembers `package.json`, the lockfiles and `.npmrc`, then writes. If the install fails or you interrupt it, it puts those files back as they were (`node_modules` is not rolled back) and says so; files it could not put back are named.

## For developers

[acde-new.md](../../../agents/acde-new.md); the config's fields are in the SDK and the agent skill.
