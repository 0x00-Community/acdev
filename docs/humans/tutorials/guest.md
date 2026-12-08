# Tutorial: run Dopame OS in a guest and debug your app there

Synced with docs/agents on 2026-11-24

`acdev runtime app` (after `acdev build`) runs your app in a window on your own desktop. To see it inside the real Dopame OS, start a guest. You need QEMU and UEFI firmware (what each platform needs: [vm/host.md](../../agents/vm/host.md)).

## 1. Get an image and start the guest

```sh
acdev vm fetch      # the newest Dopame OS image (minutes, once)
acdev vm start      # boots in the background and waits until ready
acdev vm status
```

## 2. Log in

```sh
acdev vm login                 # logs the test user in at the login page
acdev vm screenshot shot.png   # check what the guest shows
```

## 3. Put your app in and look at it

acdev 2.x (2.1.1) has no `acdev push` and no session commands. It can copy files into the guest (`acdev vm push LOCAL [REMOTE]`, to `/opt/acdev/` when no `REMOTE` is given) and show the screen (`acdev vm screenshot FILE`). The rest of this step is acdev 1.x.

From your project directory:

```sh
acdev push                         # build and swap the app's files into the guest
acdev inspect --session vm         # the guest screen as text, with refs
acdev act w1.12 click --session vm
acdev timeline --session vm        # one time-ordered list from the guest's logs
```

`acdev push` refuses a changed manifest; install the package properly then (see `acdev push --help`).

## 4. When you are done

```sh
acdev vm stop
```

Everything about the guest: [vm.md](../../agents/vm.md).
