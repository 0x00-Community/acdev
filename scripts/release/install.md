# Set up acde

You are a coding agent, and the user asked you to set up acde on this machine. acde is the command line tool for building apps and desktops for Dopame OS. Do the steps below in order and run the commands yourself. Ask the user only where a step says to. End with the report in the last step.

Everything you need comes from `https://dl.0x00.community/agentcomputer/acdev/`. Do not fetch installers for acde from anywhere else.

## 1. A JavaScript runtime

acde runs on Bun 1.4 or newer, or Node.js 22.3 or newer. Check what is there:

```sh
bun --version
node --version
```

If neither is new enough, ask the user whether to install Bun (https://bun.sh) or Node.js (https://nodejs.org), install the one they choose the way its site says, and check again.

## 2. Install acde

macOS and Linux:

```sh
curl -fsSL https://dl.0x00.community/agentcomputer/acdev/install.sh | sh
```

Windows, in PowerShell:

```powershell
irm https://dl.0x00.community/agentcomputer/acdev/install.ps1 | iex
```

Run the plain command unless the user asked for something else. The installers take options: a version (`sh -s -- --version X.Y.Z`; in PowerShell `ACDEV_VERSION`), leaving the shell startup files or the user `Path` alone (`sh -s -- --no-modify-path`; in PowerShell `ACDEV_NO_MODIFY_PATH=1`), and another install directory (`ACDEV_INSTALL`, both). `irm | iex` cannot pass parameters, so in PowerShell set the environment variables first, or run `& ([scriptblock]::Create((irm https://dl.0x00.community/agentcomputer/acdev/install.ps1))) -Version X.Y.Z -NoModifyPath`.

If the user asked for npm, or the machine installs its tools with npm (a CI image, a container), run `npm install -g @dopame/acdev` instead (Node.js 22.3 or later; add `@X.Y.Z` for a version). It installs acde with the runtime for this platform, acdev-win, next to it, puts `acde` where npm puts global commands (`npm prefix -g`), and changes no shell startup file; the steps below are the same.

The installer downloads the acde archive and the Dopame runtime it pairs with (the binary for this platform and its host files), checks every SHA-256, and unpacks them into `~/.acdev` (`%USERPROFILE%\.acdev` on Windows): `acde` goes into `bin`, the runtime into `libexec/acdev-win` next to it. It then adds that directory to PATH: on macOS and Linux in the startup files of every shell installed (bash, zsh, fish, sh, csh/tcsh, nushell; login shells included), on Windows in front of the user `Path`. It needs no root. On Linux it unpacks the runtime with `zstd`; if `zstd` is missing it stops before installing anything and says so: install the `zstd` package and run it again. If any download or check fails, it installs nothing and an earlier install stays as it was. Running it again upgrades an existing install, runtime included.

The PATH change reaches new shells only. When the shell you are in does not have it yet, the installer's last line is the command that puts it on PATH there; run it, or call acde by its path, `~/.acdev/bin/acdev` (Windows: `%USERPROFILE%\.acdev\current\bin\acdev.cmd`).

## 3. Check that it runs

```sh
acde --help
```

It prints its usage, a line beginning `Usage: acde <command>`, then the commands in groups, and exits with code 0. If it says Bun or Node.js is missing or too old, go back to step 1.

## 4. Install the acdev skill

acde carries a skill in the Agent Skills format: how to create, run, inspect and test acde projects, with a reference for every command, config field and module. Install it:

```sh
acde skills install
acde skills
```

The first command links the skill into `~/.agents/skills` and into the skills directory of every agent it finds on this machine. The second lists where it now is. Look for your own skills directory in that list:

- If it is there, you are done with this step.
- If you read skills from a directory that is not listed, run `acde skills install --dir <that directory>`.
- If you have no skills mechanism, run `acde skills path`; it prints a directory whose `SKILL.md` is the entry point. Offer to add a line to the user's instruction file for you that says to read that file before working on an acde project.

Most agents load new skills when a session starts. For the rest of this session, read `SKILL.md` in the directory `acde skills path` prints before you do anything else with acde.

## 5. Check the setup

`acde dev` and `acde test` run apps in the Dopame runtime. The installer put the runtime that this acde pairs with in `libexec/acdev-win`, so they should work now. acde looks for the runtime in `ACDEV_RUNTIME`, then in `libexec/acdev-win` of the install; not on PATH, where `acde` is the CLI. Check everything acde needs:

```sh
acde doctor
```

It prints one line per check, each beginning `ok`, `warn`, `error` or `skip`, a line beginning `fix:` under each warning and error, and a last line beginning `acde doctor:`; it exits with code 1 when a check is an error. The `runtime` line names the runtime it found with its version and contract level, and the `gpu` line is the runtime drawing a test frame on this machine's GPU.

- An error on the `runtime` line (none found, or one that does not run) means the install did not finish: run `acde doctor --fix --yes`, which runs the installer of this version again (after an npm install: run the same `npm install -g` again), and report what it printed. Only if the installer cannot work here (no access to `https://dl.0x00.community/`, or no acdev-win build for this platform), ask the user whether to set the runtime up by hand; if they agree, follow the section "Install the runtime by hand" in the skill's `references/start/install.md` (in the directory `acde skills path` prints), and nothing else: do not build it or fetch it from anywhere else.
- Any other error: report the line and its fix to the user. A `gpu` error means the runtime cannot draw on this machine; it is not something to work around.
- Warnings and skips do not stop the next step. A `PATH` warning is expected in a shell started before the install (step 2), and the `project` check is skipped because there is no project yet.

## 6. Try it

In a temporary directory:

```sh
acde new hello --template html --yes
cd hello
acde check
acde build
```

`acde check` prints a line beginning `ok: hello, app`, and `acde build` one beginning `acde: built app hello into`. Then run the app without a window and take a picture of it:

```sh
acde dev --headless
```

`acde dev` keeps running: start it in the background. It first prints a line beginning `acde: dev app hello (headless):` (the build is done and acdev-win is starting). The session is ready when `acde webs`, run from the same directory, lists a page whose APP is `hello`; until then `acde webs` says `no acde dev is running`, so run it again every second or two, for up to a minute. Then run `acde shot hello -o hello.png`, look at the PNG, and end the session with `acde stop`. Remove the temporary directory when you are done.

## 7. Report

Tell the user, in a few lines:

- the acde version installed and where (`~/.acdev/versions/<version>`), and whether a new terminal is needed for PATH;
- which JavaScript runtime acde will use;
- where the skill was installed (the output of `acde skills`);
- what `acde doctor` printed: the acdev-win it found with its version and contract level, the `gpu` line, and every warning and error;
- which commands of step 6 you ran and what they printed, and anything that failed.

Report only what you ran and saw. Then suggest a first step: `acde new my-app`.
