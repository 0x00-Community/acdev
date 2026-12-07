# Debugging inside the guest

Synced with docs/agents on 2026-12-07

Once a guest runs, acde can set it up for testing, log a user in, and point every session command at the session on the guest's screen. Then `acde inspect`, `act`, `screen`, `console`, `acde test` and the MCP tools work on the real Dopame OS exactly as on your own `acde dev`.

## Setting the guest up: provision

```sh
acde vm provision --acdes ~/src/acdes --acdes-bins <guest build of acdes> --libacde ~/src/libacde \
  --pkgs <folder with the dopame package> --harness <dopame-harness build>
```

`provision` turns a fresh image into a test machine, and can be run again any time (the result is the same):

- creates the test user (default `tester`, `--user` to change; password `--password`, default `dopame-dev`, the same for `acde vm login`, `acde vm smoke` and `acde test --vm`);
- installs `acdev-guest-tools`, a pacman package that holds acdev's daemon, the guest agent, the scripts for the simulated hardware and test sudo rules (it is never installed on a real system);
- lays acdes out from your checkout with its own `PKGBUILD` (`--acdes` and the guest build of its programs; `--system-agent-bin`, `--proxy-bin`, `--manager-node` for the separate programs), or installs packages from a folder (`--pkgs`);
- puts greetd on the acdes login page;
- sets up the simulated Wi-Fi, Bluetooth and battery (see [Simulated hardware](hardware.md));
- removes anything pushed with `acde push`;
- restarts greetd unless `--no-restart`.

`acde vm start --fresh` throws all of this away, so provision again after it.

## Logging in

```sh
acde vm login          # log tester in at the login page
acde vm login qa
```

No key presses: the password goes into the guest as a file only root can read, the failed-login counter is reset, and acdes' development login hands it to the waiting login page, then waits up to 30 seconds for the session. Exit codes: 0 logged in (or already was), 1 wrong password or no session came, 2 not an acdev guest, 3 no login page waiting.

## Smoke check

```sh
acde vm smoke
```

A check of a few minutes after a build or a push: acdevd answers, the login page answers, tester logs in, the desktop page has loaded, and every page answers. One line per step (`ok`, `FAIL` or `skip`), and last the total time. Before the pages step it waits until the list of pages has stayed the same for 3 seconds (at most 20), so pages that come up after the desktop, such as the wallpaper backends, are checked too. A first login turned down and a second that goes in passes, noted as the known first login after a guest restart. When someone is already logged in, the login page and the login are skipped. The first failing step ends the check, keeps evidence (as `acde evidence`, with the guest journal, the timeline and the process state of pages that do not answer) and exits 1. A wrong password counts in pam_faillock; `acde vm login` clears the count after every failed try, so a smoke run does not lock the account.

You can also log in by hand from the command line: the login page itself is reachable (below), so `act` on the account, `settext` the password field and press Enter.

## The session on the screen: --session vm

`--session vm` connects to whatever session is on the guest's screen: the **login page** until someone logs in (its page is named `greeter`), then the user's session. When the screen is locked, `inspect` without `--window` shows the **lock page** (page `lock`), and `settext` plus Enter in its password field unlocks. A session that is not in front (after switching users) has to be brought in front first (`loginctl activate`).

What differs from a session on your machine:

- `webs` adds whether the screen is locked, marks the lock page, and marks a page that did not answer within 1.5 s as `(not answering)`.
- `console` and `network` without `--web` merge every page process: the desktop, its panels, the lock page and every app, sandboxed ones too.
- `input` goes through the compositor; typing text that is not ASCII goes through the focused element of the page instead.
- `screen` comes back over the channel and is written on your machine.
- `devtools` gives each page process its own port, forwarded to your machine.
- `appearance` changes the system setting itself; the desktop, apps and lock page follow.
- `call`, `approvals`, `explain` and the merged `timeline` with the guest journal exist only here (see [Screenshots, logs and diagnosis](../develop/observe.md)).
- `acde stop` refuses: the session ends when the user logs out, and `acde vm stop` stops the guest.

When the desktop process restarts in the guest (a crash, a reload), pages are briefly missing; the driver and tests wait and retry read-only requests instead of failing at once.

## Is this safe on a real system?

The debug channel exists only in guests `acde vm` started: it hands the guest a fresh key through QEMU's firmware configuration, which nothing inside the guest can fake. A production Dopame OS has no key, and acdes refuses the debug connection, screenshots of the lock page, the development login and audit explanations there.

## Trying your app on the real system

- `acde push --session vm` lays a changed build of your project over the installed package and reloads it, without building a pacman package (see [Checking, building and installing](../projects/build-and-install.md)).
- `acde test --vm` runs your end-to-end tests in the logged-in session (see [End-to-end tests](../develop/testing.md)).

## For developers

[vm/image.md](../../../agents/vm/image.md) (provision), [vm/guest-tools.md](../../../agents/vm/guest-tools.md), [agent.md](../../../agents/agent.md) (the guest agent), [devd.md](../../../agents/devd.md) (acdevd and the tunnel), [vm.md](../../../agents/vm.md) (login and the session on the screen).
