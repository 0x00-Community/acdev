#!/bin/bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
user=$1 restart=$2 password=$(cat "$here/password"); rm -f "$here/password"
step() { echo "acdev provision: $*"; }
warned="$here/warnings"
: >"$warned"
warn() { echo "acdev provision: warning: $*" >&2; echo "$*" >>"$warned"; }
note() { echo "acdev provision: note: $*" >&2; }

step "the package database"
synced=0
for try in 1 2 3; do
  if pacman -Sy --noconfirm >/dev/null; then synced=1; break; fi
  step "pacman -Sy failed (try $try of 3)"; sleep 5
done
[ "$synced" = 1 ] || warn "pacman -Sy kept failing (no network?): installing from what is there"
for pkg in greetd xdg-user-dirs fcitx5 fcitx5-rime rime-pinyin-simp foot xdg-desktop-portal-gtk git; do
  pacman -Q "$pkg" >/dev/null 2>&1 || pacman -S --noconfirm --needed "$pkg" >/dev/null || warn "could not install $pkg"
done
pacman -Q greetd >/dev/null 2>&1 || { echo "acdev provision: greetd is not installed" >&2; exit 3; }

if [ -x /usr/bin/acdev-agent ]; then
  step "taking away what acdev push put over the packages"
  /usr/bin/acdev-agent overlay reset >/dev/null || warn "acdev-agent overlay reset failed: pushed files may cover the new packages"
fi
if [ -d "$here/kernel" ]; then
  want=$(cat "$here/kernel/version")
  have=$(pacman -Q linux-ackernel 2>/dev/null | cut -d" " -f2)
  [ -n "$have" ] || have="(not installed)"
  if [ "$want" != "$have" ]; then
    echo "acdev provision: the --kernel-pkgs packages are linux-ackernel $want, the guest runs linux-ackernel $have: take the CI batch built as $have" >&2
    exit 3
  fi
  wanted=()
  for pkg in "$here"/kernel/*.pkg.tar.zst; do
    name=$(pacman -Qqp "$pkg")
    pacman -Q "$name" >/dev/null 2>&1 || wanted+=("$pkg")
  done
  if [ "${#wanted[@]}" -gt 0 ]; then
    step "the kernel module packages from --kernel-pkgs: $(for p in "${wanted[@]}"; do basename "$p"; done | tr "\n" " ")"
    pacman -U --needed --noconfirm "${wanted[@]}" >/dev/null || { echo "acdev provision: pacman -U of the --kernel-pkgs packages failed" >&2; exit 3; }
  else
    step "--kernel-pkgs: every module package in it is installed already"
  fi
fi

if [ -d "$here/pkgs" ]; then
  for old in acdebin-system acde-dopame; do
    [ "$(pacman -Qq "$old" 2>/dev/null)" = "$old" ] || continue
    step "removing $old (replaced by acdes and dopame)"
    pacman -Rdd --noconfirm "$old" >/dev/null
  done
  step "the packages from --pkgs: $(cd "$here/pkgs" && echo *.pkg.tar.zst)"
  batch=$(for pkg in "$here"/pkgs/*.pkg.tar.zst; do pacman -Qqp "$pkg"; done)
  wants=$(for pkg in "$here"/pkgs/*.pkg.tar.zst; do bsdtar -xOf "$pkg" .PKGINFO | sed -n "s/^depend = //p"; done | sort -u)
  missing=$(pacman -T $wants | sed "s/[<>=].*//" | grep -v "^acdes" | grep -vxF -f <(printf "%s\n" $batch) || true)
  if [ -n "$missing" ]; then
    step "their repository dependencies not installed yet: $(echo $missing)"
    pacman -S --needed --noconfirm $missing >/dev/null || warn "could not install all of: $(echo $missing)"
  fi
  pacman -U --noconfirm --nodeps --nodeps --overwrite '*' "$here"/pkgs/*.pkg.tar.zst >/dev/null \
    || { echo "acdev provision: pacman -U of the --pkgs packages failed (see pacman above)" >&2; exit 3; }
fi

restore() {
  modinfo "$1" >/dev/null 2>&1 && return 0
  step "the $1 module is missing (agentos-drivers prune removes $2): installing $2 back"
  pacman -S --needed --noconfirm "$2" >/dev/null || { warn "could not install $2"; return 0; }
  modinfo "$1" >/dev/null 2>&1 || depmod -a || true
  modinfo "$1" >/dev/null 2>&1 || warn "$2 is installed but there is still no $1 module"
}
restore bochs linux-ackernel-gpu-other

sockets=
if [ -f "$here/acdes/PKGBUILD" ]; then
  step "acdes, laid out by its own PKGBUILD package()"
  laid=$(mktemp -d /var/tmp/acdev-acdes.XXXXXX)
  (
    set +u
    srcdir="$here/acdes/src" pkgdir="$laid"
    unset CARGO_TARGET_DIR
    . "$here/acdes/PKGBUILD"
    missing=$(pacman -T "${depends[@]}" || true)
    if [ -n "$missing" ]; then
      step "the acdes dependencies not installed yet: $(echo $missing)"
      pacman -S --needed --noconfirm $missing >/dev/null || warn "could not install all of: $(echo $missing)"
    fi
    package
  ) || { rm -rf "$laid"; echo "acdev provision: the acdes PKGBUILD package() failed" >&2; exit 3; }
  tar -C "$laid" -cf - . | tar -C / -xpf - --no-overwrite-dir || { rm -rf "$laid"; echo "acdev provision: laying acdes onto / failed" >&2; exit 3; }
  sockets=$(find "$laid/usr/lib/systemd/system" -maxdepth 1 -name '*.socket' -printf '%f\n' 2>/dev/null | sort || true)
  rm -rf "$laid"
  systemd-sysusers
  for conf in /usr/lib/tmpfiles.d/acde*.conf; do
    [ ! -f "$conf" ] || systemd-tmpfiles --create "$conf"
  done
  chown -R greeter:greeter /var/lib/acde/greeter
  glib-compile-schemas /usr/share/glib-2.0/schemas 2>/dev/null || true
fi
[ -x /usr/bin/acdes ] || { echo "acdev provision: /usr/bin/acdes is missing: give --pkgs (an acdes package) or --acdes the first time" >&2; exit 3; }
systemctl daemon-reload
for unit in $(systemctl list-units --type=service --state=active --plain --no-legend "acdes-*.service" | cut -d" " -f1); do
  case " acdes-system-agent.service acdes-proxy.service " in *" $unit "*) continue ;; esac
  step "$unit runs a replaced acdes binary: restarting it"
  systemctl restart "$unit" || warn "$unit did not restart"
done
for unit in $sockets; do
  step "$unit (laid out again: enabled and restarted so it listens now, not only after a reboot)"
  systemctl enable "$unit" >/dev/null 2>&1 || true
  systemctl restart "$unit" || warn "$unit did not start"
  systemctl is-active --quiet "$unit" || warn "$unit is not listening"
done
for unit in acdes-system-agent acdes-proxy; do
  [ -f "/usr/lib/systemd/system/$unit.service" ] || continue
  step "$unit (enabled by the acdes package; enabled again in case an older one left it off)"
  systemctl enable "$unit" >/dev/null 2>&1 || warn "could not enable $unit"
  systemctl restart "$unit" || warn "$unit did not start"
done

if [ -f "$here/harness/dopame-harness" ]; then
  step "the dopame-harness build"
  install -Dm755 "$here/harness/dopame-harness" /usr/lib/dopame/dopame-harness
fi

step "the user $user"
if ! id "$user" >/dev/null 2>&1; then
  groups=$(for g in wheel video input audio render seat; do if getent group "$g" >/dev/null; then printf '%s,' "$g"; fi; done)
  if [ -n "$groups" ]; then useradd -m -G "$(printf %s "$groups" | sed 's/,$//')" "$user"; else useradd -m "$user"; fi
fi
printf '%s:%s\n' "$user" "$password" | chpasswd
faillock --user "$user" --reset 2>/dev/null || true
su - "$user" -c 'LC_ALL=C.UTF-8 xdg-user-dirs-update --force' >/dev/null 2>&1 || true

if [ -d "$here/tools" ]; then
  step "acdev-guest-tools $(cat "$here/tools/version"): acdevd, acdev-agent, the simulated hardware, the test sudo rules"
  for pkg in gdb; do
    pacman -Q "$pkg" >/dev/null 2>&1 || pacman -S --noconfirm --needed "$pkg" >/dev/null \
      || warn "could not install $pkg (acdev evidence --stuck then has no user stacks)"
  done
  had=$(pacman -Q acdev-guest-tools 2>/dev/null | cut -d" " -f2 || true)
  if [ -n "$had" ] && [ "$had" != "$(cat "$here/tools/version")-1" ]; then step "it replaces $had"; fi
  for old in /usr/local/bin/acdevd /etc/systemd/system/acdevd.service /usr/local/bin/acdev-wifi /usr/local/bin/acdev-bt /usr/local/bin/acdev-btvirt-build /usr/local/bin/acdev-battery /etc/systemd/system/acdev-wifi.service /etc/systemd/system/acdev-bt.service /etc/systemd/system/acdev-battery.service; do
    if [ -e "$old" ]; then rm -f "$old"; step "$old (laid out before the package) is gone"; fi
  done
  (cd "$here/tools/root" && bsdtar -cf "$here/tools/acdev-guest-tools.pkg.tar" .PKGINFO usr)
  if pacman -U --noconfirm --overwrite '*' "$here/tools/acdev-guest-tools.pkg.tar" >/dev/null; then
    systemctl daemon-reload
    systemctl enable acdevd >/dev/null 2>&1 || warn "could not enable acdevd"
    if [ -x /usr/bin/acdev-agent ]; then
      systemctl enable acdev-agent >/dev/null 2>&1 || warn "could not enable acdev-agent"
      systemctl restart acdev-agent || warn "acdev-agent did not start"
    else
      note "this acdev-guest-tools has no acdev-agent, so the host reaches the session through the manager's dev.sock"
    fi
  else
    warn "could not install acdev-guest-tools"
  fi
  step "sudo rules for $user: the dopame guest checks swap the environment of its session agent unit"
  if [ -x /usr/lib/acdev/acdev-dev-sudo ]; then /usr/lib/acdev/acdev-dev-sudo "$user" || warn "no sudo rules for $user"; fi
fi

if [ -d "$here/hw" ]; then
  step "simulated hardware: packages, and the units /usr/lib/acdev has"
  if grep -qx acdev-wifi.service "$here/hw/on"; then restore mac80211_hwsim linux-ackernel-wifi-other; fi
  while read -r pkg; do
    [ -n "$pkg" ] || continue
    pacman -Q "$pkg" >/dev/null 2>&1 || pacman -S --noconfirm --needed "$pkg" >/dev/null || warn "could not install $pkg"
  done <"$here/hw/packages"
  if [ -f "$here/hw/btvirt" ]; then install -Dm755 "$here/hw/btvirt" /usr/local/bin/btvirt; fi
  if grep -qx acdev-bt.service "$here/hw/on" && ! command -v btvirt >/dev/null; then
    step "btvirt (no Arch package has it): building emulator/btvirt from the source of the installed bluez"
    /usr/lib/acdev/acdev-btvirt-build \
      || note "btvirt could not be built, so the simulated Bluetooth stays off (--btvirt FILE takes a prebuilt one)"
  fi
  while read -r unit; do
    [ -n "$unit" ] || continue
    systemctl disable --now "$unit" >/dev/null 2>&1 || true
    step "$unit is off"
  done <"$here/hw/off"
  systemctl daemon-reload
  while read -r name; do
    [ -n "$name" ] || continue
    systemctl enable "$name" >/dev/null 2>&1 || warn "could not enable $name"
    systemctl restart "$name" || warn "$name did not start"
    journalctl -u "$name" -n 2 --no-pager -o cat 2>/dev/null | grep "^acdev-" | sed "s/^/acdev provision: /" || true
  done <"$here/hw/on"
fi

step "greetd runs the acdes login screen"
for g in video input; do if getent group "$g" >/dev/null; then usermod -aG "$g" greeter; fi; done
mkdir -p /etc/greetd
cat >/etc/greetd/config.toml <<'EOF'
[terminal]
vt = 1

[default_session]
command = "/usr/bin/acdes --greeter"
user = "greeter"
EOF
systemctl enable greetd >/dev/null 2>&1 || true
if [ "$restart" = 1 ]; then
  step "restarting greetd"
  systemctl restart greetd
fi
if [ -s "$warned" ]; then
  echo "acdev provision: done with $(wc -l <"$warned") warning(s), so it exits 4:" >&2
  sed "s/^/acdev provision:   /" "$warned" >&2
  exit 4
fi
step "done: log in as $user"

