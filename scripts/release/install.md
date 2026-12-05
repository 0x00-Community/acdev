# Set up acde

You are a coding agent, and the user asked you to set up acde on this machine. acde is the command line tool for building apps and desktops for Dopame OS. Do the steps below in order and run the commands yourself. Ask the user only where a step says to. End with the report in the last step.

acde is the npm package `acde`. The install scripts at `https://dl.0x00.community/agentcomputer/acdev/` install it with npm, and Node.js first when it is missing. Do not fetch installers for acde from anywhere else.

## 1. Node.js

acde runs on Node.js 22.3 or newer (Bun 1.4 or newer also runs it). Check what is there:

```sh
node --version
npm --version
```

If npm is there with Node.js 22.3 or newer, go to step 2. If not, the install script in step 2 can install Node.js (Homebrew on macOS, fnm in the home directory on Linux, winget on Windows), but it asks first, and without a terminal it does not ask: ask the user whether to install Node.js, and only if they agree pass `--yes` (in PowerShell `-Yes`). If they decline, stop here and tell them to install Node.js 22.3 or newer from https://nodejs.org.

## 2. Install acde

macOS and Linux:

```sh
curl -fsSL https://dl.0x00.community/agentcomputer/acdev/install.sh | sh
```

Windows, in PowerShell:

```powershell
irm https://dl.0x00.community/agentcomputer/acdev/install.ps1 | iex
```

Run the plain command unless the user asked for something else or agreed to installing Node.js in step 1. The scripts take two options: `--yes` (install Node.js without asking) and `--version X.Y.Z` (that version of acde); pass them after `sh -s --`, as in `curl -fsSL https://dl.0x00.community/agentcomputer/acdev/install.sh | sh -s -- --yes`. `irm | iex` cannot pass parameters, so in PowerShell run `& ([scriptblock]::Create((irm https://dl.0x00.community/agentcomputer/acdev/install.ps1))) -Yes -Version X.Y.Z`. With npm already there, `npm install -g acde` does the same as the script.

The script prints one line per step, each beginning `acde-install:`, and exits with code 0 when acde is installed, 1 when it is not (it says which step failed and how to finish by hand), 2 for a wrong option. It runs `npm install -g acde`; npm also installs acdev-win, the runtime, as the platform package for this machine (`@dopame/acdev-win-<platform>`). When npm's global directory is not writable it installs into `~/.local` (Windows: `%LOCALAPPDATA%\npm`) instead. It needs no root and changes no shell startup file: when acde's directory, or the Node.js it installed, is not on PATH, its last lines say which line to add. Then either add it for the user (ask first) or call acde by the path it printed for the rest of this setup.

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

`acde dev` and `acde test` run apps in the Dopame runtime, acdev-win, which npm installed with acde as the platform package for this machine. Check everything acde needs:

```sh
acde doctor
```

It prints one line per check, each beginning `ok`, `warn`, `error` or `skip`, a line beginning `fix:` under each warning and error, and a last line beginning `acde doctor:`; it exits with code 1 when a check is an error. The `acdev-win` line names where the runtime came from, its version and contract level; the `acdev-vm` line is skipped unless the VM package is installed; the `gpu` line is the GPU acdev-win starts on.

- An error on the `acdev-win` line (none found, or one that does not run) means npm did not install the platform package: run the command its `fix:` line names, and report what it printed. Do not build the runtime or fetch it from anywhere else.
- Any other error: report the line and its fix to the user. A `gpu` error means the runtime cannot draw on this machine; it is not something to work around. A `gpu` warning about a software adapter means the preview may stay blank here: say so.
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

- the acde version installed and where (the directory the install script named), whether it installed Node.js, and whether a new terminal or a PATH line is needed;
- which JavaScript runtime acde will use;
- where the skill was installed (the output of `acde skills`);
- what `acde doctor` printed: the acdev-win it found with its version and contract level, the `gpu` line, and every warning and error;
- which commands of step 6 you ran and what they printed, and anything that failed.

Report only what you ran and saw. Then suggest a first step: `acde new my-app`.
