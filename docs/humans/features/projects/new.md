# Creating a project and keeping its SDK

> In acdev 2.x (2.1.1) `acdev new` has two templates, `html` (the default) and `desktop`; `--backend` adds `server.ts`, `--pm` defaults to `acdev`, and it runs `acdev pm lock` and `acdev pm install`. The framework templates (`--template react` and the like) below are acdev 1.x only.

Synced with docs/agents on 2026-11-24

A Dopame app is a web project: HTML, CSS and JS in any framework, optionally with a Bun or Node.js backend, plus an `acde.config.jsonc` that names the app and the capabilities it needs. A **desktop** is the same kind of project with `"type": "desktop"`: its page is the desktop itself, it can hold apps and background services. `acdev new` starts either.

## acdev new

```sh
acdev new my-app                                  # asks for what is missing
acdev new shop --template react --pm pnpm --yes   # asks nothing
```

In a terminal it asks, one question at a time: the folder (default `my-app`), app or desktop, the template, the name shown on the window, a backend (html template only), whether to install the dependencies, and whether to start a git repository (only when the folder is not in one already and git is there). Ctrl+C stops with exit code 3. Outside a terminal it asks nothing: the folder is required, the template is html, nothing is installed and no repository is made.

| Option | Meaning | Default |
| --- | --- | --- |
| `--template` | `html`, `desktop`, the Vite family `react`, `vue`, `svelte`, `solid`, `preact`, `vanilla`, or `next`, `nuxt`, `sveltekit`, `astro` | `html` |
| `--id` | the app id | from the folder name |
| `--label` | the window title | from the id |
| `--backend` | add a `server.ts` backend (html and the Vite templates) | no |
| `--pm` | `bun`, `npm`, `pnpm`, `yarn` | the one running acdev; in a terminal it asks when both Bun and Node are there |
| `--no-install` | skip the dependency install | |
| `--git` | start a git repository | |
| `--yes` | take every default | |

**Templates**:

- `html` and `desktop` are acdev's own: an `index.html`, a small script and a minimal translation setup (English and Chinese texts in `src/locales/`, the language picked from the system's), with comments in English.
- The framework templates run the framework's own scaffolder at its newest version (`create-vite`, `create-next-app`, …) through your package manager, then add an `acde.config.jsonc` and `.acde/` to `.gitignore`. Their sentences about "save to test HMR" are changed to "save to reload the page", because `acdev dev` rebuilds and reloads the page on save instead of hot module replacement.
- The app templates already list every capability field (empty, with a comment), so a new project starts even without a window and is ready to grow.

**Package manager and runtime**: a project runs on Bun when its package manager is bun, and on Node.js with npm, pnpm or yarn. acdev records it as `packageManager` in `package.json`; later commands follow the lockfile or that field, and switch to the project's runtime when they were started on the other one. Yarn projects get `nodeLinker: node-modules` (Plug'n'Play hides dependencies from the build tools).

**Scripts**: acdev's templates get `dev`, `build` and `check` scripts that call `acdev`; framework templates keep their own scripts and get `acde:dev`, `acde:build`, `acde:check` beside them. The scripts call the `acdev` on PATH: the project has no `acdev` dependency. The single-page Vite templates (React, Vue, Svelte, Solid, Preact, Vanilla) also get `acde.vite.ts` in their Vite config, so their own `dev` and `build` load pages that import `acde:` (the calls fail outside acde); SvelteKit, Astro, Nuxt and Next render pages on a server too, so import `acde:` there only in code that runs in the page. TypeScript projects get `src/acde-env.d.ts`, so the editor and `tsc` know the `acde:` modules, and the README starts with how to run the app in acde.

**When a step fails**: if laying out the files or the scaffolder fails, the half-made project is removed (a folder acdev created is deleted; an empty folder you gave is emptied, keeping `.git`). If installing the dependencies fails, the project stays and acdev says which command to run once the cause is fixed.

The config's JSON Schema is copied into the project as `acde.config.schema.json`, so editors complete and check the fields. It does not update itself when acdev updates.

## The SDK in the project

`@acde/api` holds the type declarations for the config, the `acde:` modules and the window and desktop APIs (about 200 KB, types only). It is not on npm. `acdev new` copies the SDK of this acdev into the project's `.acde-sdk/` folder and depends on it as `file:./.acde-sdk`. Commit that folder: the project then installs on another machine and in CI without acdev.

```sh
acdev sdk           # the SDK the project uses, and the one this acdev pairs with
acdev sdk update    # copy this acdev's SDK into .acde-sdk/ and reinstall
```

In acdev 1.x, `acdev check`, `acdev doctor` and the start of `acdev dev` warned when the project's SDK is not this acdev's: another path, an older tarball address, an absolute path that works only on one machine, a different version, or a different version actually installed in `node_modules`. The warning says the command that fixes it.

`acdev sdk update` is careful: it first checks everything that could fail (reading `package.json`, finding the package manager), remembers `package.json`, the lockfiles and `.npmrc`, then writes. If the install fails or you interrupt it, it puts those files back as they were (`node_modules` is not rolled back) and says so; files it could not put back are named.

## For developers

[acde-new.md](../../../agents/acde-new.md); the config's fields are in the SDK and the agent skill.
