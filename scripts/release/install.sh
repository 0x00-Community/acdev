#!/bin/sh
set -u

NODE_MAJOR=22
NODE_MINOR=3
FNM_INSTALLER=https://fnm.vercel.app/install

say() {
  printf 'acde-install: %s\n' "$*"
}

die() {
  printf 'acde-install: %s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'EOF'
usage: curl -fsSL https://dl.0x00.community/agentcomputer/acdev/install.sh | sh
       curl -fsSL https://dl.0x00.community/agentcomputer/acdev/install.sh | sh -s -- [--yes] [--version X.Y.Z]
       sh install.sh [--yes] [--version X.Y.Z]

Installs acde, the command line for Dopame apps, with npm (npm install -g acde). npm brings
the acdev-win binary for this machine with it. Without Node.js 22.3 or newer it offers to
install Node.js first: with Homebrew on macOS, else with fnm in your home directory. It never
uses sudo and changes no shell startup file. When npm's global directory is not writable it
installs into ~/.local instead.
  -y, --yes          install Node.js without asking when it is missing
  --version X.Y.Z    install that version of acde instead of the latest
EOF
}

usage_error() {
  printf 'acde-install: %s\n' "$*" >&2
  printf 'acde-install: sh install.sh --help lists the options\n' >&2
  exit 2
}

terminal() {
  [ -t 1 ] && { : </dev/tty; } 2>/dev/null
}

ask() {
  printf '%s (Y/n) ' "$1" >/dev/tty
  read -r answer </dev/tty || return 1
  case $answer in
    '' | y | Y | yes | Yes | YES) return 0 ;;
    *) return 1 ;;
  esac
}

node_version() {
  command -v npm >/dev/null 2>&1 || return 1
  command -v node >/dev/null 2>&1 || return 1
  npm --version >/dev/null 2>&1 || return 1
  node --version 2>/dev/null
}

new_enough() {
  version=${1#v}
  major=${version%%.*}
  rest=${version#*.}
  minor=${rest%%.*}
  case $major$minor in '' | *[!0-9]*) return 1 ;; esac
  [ "$major" -gt "$NODE_MAJOR" ] || { [ "$major" -eq "$NODE_MAJOR" ] && [ "$minor" -ge "$NODE_MINOR" ]; }
}

by_hand() {
  case $(uname -s) in
    Darwin) how='brew install node, or the installer from https://nodejs.org' ;;
    Linux) how=$(distro_command) ;;
    *) how='the installer from https://nodejs.org' ;;
  esac
  printf 'acde-install: install Node.js %s.%s or newer (%s), then run this again, or run npm install -g %s\n' \
    "$NODE_MAJOR" "$NODE_MINOR" "$how" "$spec" >&2
}

distro_command() {
  id=
  like=
  if [ -r /etc/os-release ]; then
    id=$(sed -n 's/^ID=//p' /etc/os-release | tr -d '"')
    like=$(sed -n 's/^ID_LIKE=//p' /etc/os-release | tr -d '"')
  fi
  case " $id $like " in
    *' arch '*) printf 'sudo pacman -S nodejs npm' ;;
    *' fedora '* | *' rhel '*) printf 'sudo dnf install nodejs npm' ;;
    *' debian '* | *' ubuntu '*) printf 'Node.js 22 from https://nodejs.org/en/download (the apt package may be older)' ;;
    *' alpine '*) printf 'sudo apk add nodejs npm' ;;
    *' opensuse'* | *' suse '*) printf 'sudo zypper install nodejs npm' ;;
    *) printf "your distribution's nodejs and npm packages, or the binaries from https://nodejs.org" ;;
  esac
}

with_brew() {
  say "installing Node.js with Homebrew (brew install node)"
  if brew list --versions node >/dev/null 2>&1; then
    brew upgrade node || return 1
  else
    brew install node || return 1
  fi
  PATH="$(brew --prefix)/bin:$PATH"
  export PATH
}

with_fnm() {
  fnm=$(command -v fnm 2>/dev/null) || fnm=
  if [ -z "$fnm" ]; then
    dir="$HOME/.local/share/fnm"
    command -v curl >/dev/null 2>&1 || { say "fnm needs curl to install, and there is no curl"; return 1; }
    command -v bash >/dev/null 2>&1 || { say "fnm's installer needs bash, and there is no bash"; return 1; }
    say "installing fnm, a Node.js version manager, into $dir"
    curl -fsSL "$FNM_INSTALLER" | bash -s -- --install-dir "$dir" --skip-shell || return 1
    fnm="$dir/fnm"
    [ -x "$fnm" ] || { say "fnm's installer did not put fnm in $dir"; return 1; }
  fi
  say "installing the Node.js LTS with fnm ($fnm install --lts)"
  "$fnm" install --lts || return 1
  "$fnm" default lts-latest || return 1
  env=$("$fnm" env --shell bash) || return 1
  eval "$env"
  node_line="eval \"\$($fnm env --use-on-cd)\""
}

install_node() {
  case $(uname -s) in
    Darwin)
      if command -v brew >/dev/null 2>&1; then
        with_brew && return 0
        say "Homebrew could not install Node.js; trying fnm"
      else
        say "there is no Homebrew here (it is not installed for you); using fnm"
      fi
      with_fnm ;;
    Linux | FreeBSD)
      with_fnm ;;
    MINGW* | MSYS* | CYGWIN*)
      say "on Windows, run the PowerShell installer: irm https://dl.0x00.community/agentcomputer/acdev/install.ps1 | iex"
      return 1 ;;
    *)
      with_fnm ;;
  esac
}

denied() {
  grep -E 'EACCES|EPERM' "$1" >/dev/null 2>&1
}

npm_install() {
  log=$1
  shift
  npm install -g "$@" "$spec" >"$log" 2>&1
}

tail_of() {
  tail -n 20 "$1" | sed 's/^/  /' >&2
}

on_path() {
  case ":$original_path:" in
    *":$1:"*) return 0 ;;
    *) return 1 ;;
  esac
}

main() {
  yes=0
  version=
  while [ $# -gt 0 ]; do
    case $1 in
      -y | --yes) yes=1 ;;
      --version)
        [ $# -ge 2 ] || usage_error "--version needs a version, such as 1.3.0"
        version=$2
        shift ;;
      --version=*) version=${1#--version=} ;;
      -h | --help)
        usage
        exit 0 ;;
      *) usage_error "unknown argument $1" ;;
    esac
    shift
  done
  if [ -n "$version" ]; then
    printf '%s\n' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$' ||
      usage_error "--version $version: not a version such as 1.3.0"
    spec="acde@$version"
  else
    spec=acde
  fi
  original_path=$PATH
  node_line=

  if found=$(node_version) && new_enough "$found"; then
    say "using Node.js $found and npm $(npm --version)"
  else
    if [ -n "${found:-}" ]; then
      why="Node.js $found is older than $NODE_MAJOR.$NODE_MINOR"
    else
      why="npm (Node.js) is not installed"
    fi
    if [ "$yes" = 1 ]; then
      say "$why; installing it (--yes)"
    elif terminal; then
      if ! ask "$why. Install Node.js $NODE_MAJOR.$NODE_MINOR or newer now?"; then
        say "installed nothing"
        by_hand
        exit 1
      fi
    else
      printf 'acde-install: %s, and this is not a terminal to ask in: pass --yes to install Node.js without asking\n' "$why" >&2
      by_hand
      exit 1
    fi
    if ! install_node; then
      printf 'acde-install: installing Node.js failed\n' >&2
      by_hand
      exit 1
    fi
    if ! found=$(node_version) || ! new_enough "$found"; then
      printf 'acde-install: installing Node.js did not give a working npm with Node.js %s.%s or newer\n' "$NODE_MAJOR" "$NODE_MINOR" >&2
      by_hand
      exit 1
    fi
    say "installed Node.js $found; new terminals find it, this one may not"
  fi

  log=$(mktemp "${TMPDIR:-/tmp}/acde-install.XXXXXX") || die "could not make a temporary file"
  trap 'rm -f "$log"' EXIT
  say "installing acde (npm install -g $spec)"
  if npm_install "$log"; then
    bin="$(npm prefix -g)/bin"
  elif denied "$log"; then
    prefix="$HOME/.local"
    say "npm's global directory ($(npm prefix -g 2>/dev/null)) is not writable; installing into $prefix instead (npm install -g --prefix $prefix $spec)"
    if ! npm_install "$log" --prefix "$prefix"; then
      printf 'acde-install: installing acde into %s failed:\n' "$prefix" >&2
      tail_of "$log"
      die "finish by hand: npm install -g --prefix $prefix $spec"
    fi
    bin="$prefix/bin"
  else
    printf 'acde-install: installing acde failed:\n' >&2
    tail_of "$log"
    die "finish by hand: npm install -g $spec"
  fi

  if ! said=$("$bin/acde" --version 2>&1); then
    printf 'acde-install: acde was installed, but %s/acde --version failed:\n' "$bin" >&2
    printf '%s\n' "$said" | tail -n 20 | sed 's/^/  /' >&2
    exit 1
  fi
  say "installed acde $(printf '%s\n' "$said" | head -n 1) in $bin"
  if [ -n "$node_line" ]; then
    say "to use Node.js and acde in new terminals, add this line to your shell's startup file: $node_line"
  elif ! on_path "$bin"; then
    say "$bin is not on PATH; add this line to your shell's startup file: export PATH=\"$bin:\$PATH\""
  fi
  say "done: run acde --help, or acde new my-app"
}

main "$@"
