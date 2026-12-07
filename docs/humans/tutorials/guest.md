# Tutorial: run Dopame OS in a guest and debug your app there

Synced with docs/agents on 2026-12-07

`acde dev` runs your app in a window on your own desktop. To see it inside the real Dopame OS, start a guest. You need QEMU and UEFI firmware (what each platform needs: [vm/host.md](../../agents/vm/host.md)).

## 1. Get an image and start the guest

```sh
acde vm fetch      # the newest Dopame OS image (minutes, once)
acde vm start      # boots in the background and waits until ready
acde vm status
```

## 2. Log in

```sh
acde vm login                 # logs the test user in at the login page
acde vm screenshot shot.png   # check what the guest shows
```

## 3. Put your app in and look at it

From your project directory:

```sh
acde push                         # build and swap the app's files into the guest
acde inspect --session vm         # the guest screen as text, with refs
acde act w1.12 click --session vm
acde timeline --session vm        # one time-ordered list from the guest's logs
```

`acde push` refuses a changed manifest; install the package properly then (see `acde push --help`).

## 4. When you are done

```sh
acde vm stop
```

Everything about the guest: [vm.md](../../agents/vm.md).
