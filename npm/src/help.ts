import { Color, type Palette } from './color.ts'
import { Settings, type Setting } from './session/settings.ts'

export interface HelpOption {
  readonly flag: string
  readonly about: string
}

export interface HelpCommand {
  readonly name: string
  readonly group: string
  readonly args: string
  readonly summary: string
  readonly about: readonly string[]
  readonly options: readonly HelpOption[]
  readonly examples: readonly string[]
}

const WINDOW_ACTIONS: readonly string[] = ['close', 'minimize', 'restore', 'fill', 'fullscreen', 'move', 'resize', 'raise', 'topmost']

const SESSION: HelpOption = {
  flag: '--session PID|vm',
  about: 'The acde dev to use (default: the one whose projects hold this directory); vm: the session on the screen of '
    + 'the acde vm guest (the login page until someone logs in)',
}

const VM_DIR: HelpOption = {
  flag: '--vm-dir DIR',
  about: 'With --session vm: the folder of that acde vm guest (default ~/.local/share/acdev/vm; on Windows %LOCALAPPDATA%\\acdev\\vm)',
}

const WIN_BINARY: HelpOption = {
  flag: '--acdev-win PATH',
  about: 'The acdev-win binary to run, such as a build of your own (default: this platform\'s @dopame/acdev-win package; '
    + 'its version must be acde\'s, and one given here must speak acde\'s protocol)',
}

const options = (table: readonly Setting[]): HelpOption[] => table.map((setting) => ({ flag: Settings.usage(setting), about: setting.about }))
const RUNTIME = options(Settings.RUNTIME)

const SDK: HelpOption = {
  flag: '--sdk DIR',
  about: 'Another copy of @acde/api to pair with and copy into the project, such as a checkout of your own (default: the one that comes with acde)',
}
const BUILD = options(Settings.BUILD)

const browser = (opens: string): HelpOption => ({
  flag: '--browser PATH|none',
  about: `The browser ${opens} DevTools in; none opens nothing and only prints the address (default: Edge, then Chrome `
    + 'on Windows; Chrome, then Edge on macOS; Chrome, Chromium or Edge on PATH on Linux)',
})

const VM_BINARY: HelpOption = {
  flag: '--acdev-vm PATH',
  about: 'The acdev-vm binary, such as a build of your own (default: this platform\'s @dopame/acdev-vm package)',
}

export class Help {
  static readonly WIDTH = 80
  static readonly MAX = 100
  static readonly MIN = 40
  static readonly GROUPS = ['Project', 'Develop', 'Inspect a running session', 'Emulator', 'Agents'] as const

  static commands(templates: readonly string[], actions: readonly string[]): readonly HelpCommand[] {
    const inspecting = (name: string, args: string, summary: string, about: string[], options: HelpOption[] = [],
      examples: string[] = []): HelpCommand =>
      ({ name, group: 'Inspect a running session', args, summary, about, options: [...options, SESSION, VM_DIR], examples })
    return [
      {
        name: 'new',
        group: 'Project',
        args: '[dir]',
        summary: 'Create a project from a template',
        about: [
          'Creates a project in dir and installs its dependencies, the SDK included. In a terminal it asks for '
            + 'whatever is missing; with --yes it asks nothing.',
        ],
        options: [
          { flag: '--template T', about: `The template: ${templates.join(', ')} (default: html)` },
          { flag: '--id ID', about: 'The app id (default: from the directory name, when its letters and digits are all ASCII)' },
          { flag: '--label NAME', about: 'The name shown on the window (default: the directory name)' },
          { flag: '--backend', about: 'Add a server.ts backend (html and the Vite templates)' },
          { flag: '--pm PM', about: 'One of bun, npm, pnpm, yarn (default: the one running acde)' },
          { flag: '--no-install', about: 'Do not install the dependencies' },
          { flag: '--git', about: 'Start a git repository' },
          { flag: '--yes', about: 'Ask nothing; take the defaults' },
          SDK,
        ],
        examples: ['acde new my-app', 'acde new shop --template react --pm pnpm --yes'],
      },
      {
        name: 'check',
        group: 'Project',
        args: '[dir]',
        summary: 'Check the config as the runtime reads it',
        about: [
          'Checks acde.config.jsonc (or a package\'s manifest) and the acde: imports, and the capabilities a '
            + 'platform lacks in each way of running (required ones are errors, optional ones notes).',
        ],
        options: [{ flag: '--platform P', about: 'One of windows, macos, linux (default: this one)' }],
        examples: ['acde check', 'acde check --platform linux'],
      },
      {
        name: 'build',
        group: 'Project',
        args: '[dir]',
        summary: 'Build the project into a package',
        about: ['Builds the project into a package directory whose package.json is the manifest.'],
        options: [{ flag: '--out DIR', about: 'Where to build (default: .acde)' }, ...BUILD],
        examples: ['acde build', 'acde build --bundler vite'],
      },
      {
        name: 'install',
        group: 'Project',
        args: '[dir]',
        summary: 'Build, then install the package on this machine',
        about: [
          'Builds, then installs into $XDG_DATA_HOME/acde/packages (default ~/.local/share/acde/packages, on '
            + 'Windows %USERPROFILE%\\.local\\share\\acde\\packages); a hand-written package is linked.',
        ],
        options: [{ flag: '--out DIR', about: 'Where to build first (default: .acde)' }, ...BUILD],
        examples: ['acde install'],
      },
      {
        name: 'uninstall',
        group: 'Project',
        args: '[id|dir]',
        summary: 'Remove a package acde install put on this machine',
        about: [
          'Removes what acde install put there (a link: only the link). Says what first and asks; stops when '
            + 'an acde dev uses it. No argument: lists the installed packages.',
          'The apps\' data (their storage and backend data) stays unless --data is given; in a terminal it asks.',
          'Exit code 1: an acde dev uses it, or a wrong argument; 2: not installed; 3: not confirmed.',
        ],
        options: [
          { flag: '--yes', about: 'Remove without asking (the data stays unless --data)' },
          { flag: '--data', about: 'Also remove the apps\' data' },
          { flag: '--keep-data', about: 'Keep the apps\' data without asking' },
          { flag: '--storage DIR', about: 'Where the apps\' web storage is, when acde dev ran with --storage DIR (default: the user\'s data directory)' },
        ],
        examples: ['acde uninstall', 'acde uninstall com.example.app --yes --data'],
      },
      {
        name: 'sdk',
        group: 'Project',
        args: '[update] [dir]',
        summary: 'Show or update the project\'s SDK',
        about: [
          'Shows the project\'s @acde/api and the version this acde pairs with. update copies this acde\'s SDK into the '
            + 'project\'s .acde-sdk/, points the dependency at it (file:./.acde-sdk) and reinstalls with the project\'s package manager.',
        ],
        options: [SDK],
        examples: ['acde sdk', 'acde sdk update'],
      },
      {
        name: 'dev',
        group: 'Develop',
        args: '[dir...]',
        summary: 'Run the project in acdev-win and reload on change',
        about: [
          'Builds, runs in acdev-win, and rebuilds and reloads what changed. One project: its desktop or app. '
            + 'Several projects or --desktop: all in that desktop (default: the desktop project among them, '
            + 'else dopame).',
          'The runtime settings, from --package-dir on, go to acdev-win as they are; acde reads no environment variable of its own.',
        ],
        options: [
          { flag: '--headless', about: 'No host window (machines without a display, CI)' },
          {
            flag: '--verbose',
            about: 'Also the runtime\'s own info log (by default only what the pages and backends print, '
              + 'and the runtime\'s warnings and errors)',
          },
          { flag: '--app ID', about: 'With several apps in a project, the one to open' },
          { flag: '--desktop ID|DIR', about: 'Run the projects in that desktop' },
          { flag: '--out DIR', about: 'Where to build (default: .acde; one project only)' },
          { flag: '--force', about: 'Start even when another acde dev runs the same project' },
          {
            flag: '--inspect-backend[=PORT]',
            about: 'Start app backends with their debugger on 127.0.0.1 (Bun: WebKit inspector, Node: Chrome DevTools '
              + 'protocol) and print where to attach; each backend gets a free port, or PORT in a session of one app',
          },
          { flag: '--lock', about: 'Open the lock page of the desktop project alone, with a stand-in acde:lock (see the lock page checks)' },
          browser('F12 opens'),
          ...BUILD,
          WIN_BINARY,
          ...RUNTIME,
        ],
        examples: [
          'acde dev', 'acde dev --headless', 'acde dev ./app ./desk', 'acde dev --inspect-backend=9229',
          'acde dev --size 1280x800 --color-scheme dark --memory-storage',
        ],
      },
      {
        name: 'test',
        group: 'Develop',
        args: '[dir|file...]',
        summary: 'Run the end-to-end tests (*.e2e.ts)',
        about: [
          'Runs *.e2e.ts files (import from acde/test); each test gets a fresh, isolated acde dev, headless '
            + 'unless --headed. What a failing test left goes to <project>/.acde/test-results/<time>-run (the newest 20 runs are kept).',
          '--bundler, --load-addons and the runtime settings (from --package-dir on) go to the acde dev of every test; '
            + 'each test fixes --size 1280x800, --color-scheme light and --memory-storage itself. Not with --vm.',
        ],
        options: [
          { flag: '-t PATTERN', about: 'Only the tests whose names match' },
          { flag: '--headed', about: 'Show the windows (default: headless)' },
          { flag: '--desktop ID|DIR', about: 'Run the app in that desktop' },
          {
            flag: '--vm',
            about: 'Run in the logged-in session in the guest of acde vm: one file at a time, every test in the same '
              + 'session; home is that user\'s HOME; the user\'s password is set to --password (default '
              + 'dopame-dev) and faillock reset first',
          },
          { flag: '--password PASSWORD', about: 'With --vm: the guest test user\'s password (default dopame-dev)' },
          { flag: '--vm-dir DIR', about: 'With --vm: the folder of that acde vm guest (default ~/.local/share/acdev/vm)' },
          { flag: '--timeout MS', about: 'Milliseconds per test (default: 60000)' },
          { flag: '--bail', about: 'Stop at the first failure' },
          { flag: '--workers N', about: 'Files at once (default: half the cores, at most 4; 1 headed or with --bail)' },
          { flag: '--retries N', about: 'Run a failing test again (passing later means flaky; default: 0)' },
          { flag: '--trace', about: 'A screenshot after every step and trace.html for every test' },
          { flag: '--video[=on]', about: 'An animated PNG of the screen of failing tests (=on: of every test)' },
          { flag: '-u, --update-screenshots', about: 'Rewrite the screenshot baselines' },
          { flag: '--last-failed', about: 'Run only the tests that failed in the last run' },
          { ...WIN_BINARY, about: `${WIN_BINARY.about}; not with --vm` },
          ...BUILD,
          ...options(Settings.TEST),
        ],
        examples: ['acde test', 'acde test e2e/notes.e2e.ts -t saves --headed'],
      },
      {
        name: 'doctor',
        group: 'Develop',
        args: '[dir]',
        summary: 'Check this machine for acde dev and say how to fix it',
        about: [
          'Checks acde on PATH, Bun and Node.js, acdev-win and acdev-vm (where each comes from, its version and '
            + 'contract level), the GPU acdev-win picks (from one headless serve), running sessions, the project in dir '
            + 'and the agent skill. Exit code 1 on an error.',
        ],
        options: [
          { flag: '--online', about: 'Also check whether a newer acde is out' },
          { flag: '--json', about: 'Print one JSON object' },
          { flag: '--fix', about: 'Then fix what acde may (the skill, .acde/ in .gitignore, the sessions directory)' },
          { flag: '--yes', about: 'With --fix, also do what downloads or stops something, without asking' },
          WIN_BINARY,
          VM_BINARY,
        ],
        examples: ['acde doctor', 'acde doctor --fix'],
      },
      inspecting('webs', '', 'List the pages acdev-win runs', ['The webs (windows\' pages) of the session, and the '
        + 'camera or microphone prompts that wait.'], [], ['acde webs']),
      inspecting('inspect', '', 'Print the screen as text, with refs', [
        'The windows, then the elements of the focused window, one per line with a ref such as w1.12 that act takes.',
        'Exit code 2: --find found nothing.',
      ], [
        { flag: '--find TEXT', about: 'Only elements whose name or value contains TEXT' },
        { flag: '--window W', about: 'That window instead of the focused one' },
        { flag: '--all', about: 'Every window not marked [minimized], and elements hidden by opacity: 0' },
        { flag: '--offscreen', about: 'Also elements scrolled out of view' },
      ], ['acde inspect', 'acde inspect --find Save']),
      inspecting('query', '<selector>', 'Find elements by CSS selector', [
        'The elements a CSS selector matches in the focused window, each with a ref act takes; also what inspect '
          + 'leaves out (not rendered ones are marked [hidden]).',
        'Exit code 2: nothing matches.',
      ], [
        { flag: '--window W', about: 'That window instead of the focused one' },
        { flag: '--ref REF', about: 'Only under that element' },
        { flag: '--limit N', about: 'At most N elements, 1 to 3000 (default: 600)' },
      ], ['acde query "button.primary"']),
      inspecting('act', '<ref> <action> [arg]', 'Click, type, press keys… on a ref', [
        'Performs one action on a ref from inspect or query and prints what changed.',
        `Actions: ${actions.filter((a) => !WINDOW_ACTIONS.includes(a)).join(', ')}. A window ref (w1) also takes `
          + `${WINDOW_ACTIONS.join(', ')}.`,
        'key takes key names separated by spaces (ctrl+a backspace); type and settext take text; drag takes the '
          + 'target ref; scroll takes pixels.',
        'move takes screen x,y (100,80) and keeps the size; resize takes WxH (800x600) and keeps the place; raise '
          + 'brings the window to the front; topmost keeps it above ordinary windows (arg off lets it go). Only a '
          + 'normal window moves or resizes; the desktop, a minimized, filled or '
          + 'full-screen window, and the window of a single-app session are refused with the reason.',
        'drag presses, holds 150 ms, moves in 10 steps a frame apart and rests a frame before letting go, like a '
          + 'hand; to put a window at an exact place use move.',
        'Exit code 1: the action was not done, or the ref does not exist (acde inspect --find gives current refs).',
      ], [], ['acde act w1.12 click', 'acde act w1.3 type "hello"', 'acde act w1.3 key "ctrl+a backspace"',
        'acde act w1 move 100,80', 'acde act w1 resize 800x600']),
      inspecting('input', '<web> <events|->', 'Send raw mouse and keyboard events to a page', [
        'Sends a JSON array of events to a web (a web name, an app id or desktop), in its CSS pixels; - reads it from '
          + 'stdin. Events: {"type":"move","x":..,"y":..}, down / up (x, y, button: left | right | middle), wheel (x, y, '
          + 'dx, dy), keydown / keyup (key: "ArrowLeft", "Shift", "a"…; one character types that character, so "A", "!" and " "'
          + ' need no Shift), text (text, in its place among the keys), wait (ms, up to 10000).',
        'move, down and up take pen: {pressure 0..1, tiltX / tiltY -90..90, twist 0..359, tangentialPressure -1..1, eraser} '
          + 'for a tablet pen (pointerType "pen"; the eraser end presses button 5); left out is 0. The run ends as a mouse again.',
        'Moves are a frame apart, so a run of moves with the button down draws a path; keydown, wait, keyup holds a key.',
        'The runtime paces it like a hand: a move right after a down waits 150 ms and an up waits a frame, since '
          + 'a window follows a title-bar drag only while the button is still down when its move request reaches the '
          + 'compositor. A wait you put there yourself is kept instead.',
      ], [], [
        'acde input game \'[{"type":"keydown","key":"ArrowRight"},{"type":"wait","ms":500},{"type":"keyup","key":"ArrowRight"}]\'',
        'acde input paint \'[{"type":"move","x":10,"y":10},{"type":"down","x":10,"y":10},{"type":"move","x":60,"y":40},{"type":"up","x":60,"y":40}]\'',
      ]),
      inspecting('eval', '<web> <code|->', 'Evaluate JavaScript in a page', [
        'Runs code in a web (a web name, an app id or desktop) and prints the result as JSON; - reads the code '
          + 'from stdin.',
      ], [], ['acde eval notes "document.title"']),
      inspecting('shot', '<web>', 'Take a PNG of a window', [
        'A PNG of the web\'s window; prints its path. The desktop\'s page has no panels it pinned (a Dock, '
          + 'a menu bar): take acde screen to see them.',
        'With --ref or --rect only that part: the window is taken whole and cut at the element\'s rectangle (device pixels follow the window\'s scale). '
          + 'An element out of view, or a rect that reaches past the window, is an error.',
      ],
        [
          { flag: '-o, --output FILE', about: 'Where to write it (default: ./<web>.png)' },
          { flag: '--ref REF', about: 'Only this element (or window) of this web\'s window, like w3.12' },
          { flag: '--rect X,Y,W,H', about: 'Only this area, in logical pixels from the window\'s top left' },
        ], ['acde shot notes', 'acde shot notes --ref w1.12', 'acde shot notes --rect 0,0,200,120']),
      inspecting('screen', '', 'Take a PNG of the whole screen', [
        'A PNG of the whole screen, every window composed. With --ref or --rect only that part, cut from the whole screen '
          + '(in a guest session too). An element out of view, or a rect past the screen, is an error.',
      ], [
        { flag: '-o, --output FILE', about: 'Where to write it (default: ./screen.png)' },
        { flag: '--ref REF', about: 'Only this element or window, like w3.12 or w3' },
        { flag: '--rect X,Y,W,H', about: 'Only this area, in the screen\'s logical pixels' },
      ], ['acde screen', 'acde screen --ref w0.4', 'acde screen --rect 0,0,400,48']),
      inspecting('console', '', 'Print the pages\' console output and errors', [
        'The pages\' console.* lines and uncaught errors.',
        'In a guest session (--session vm) without --web every page process answers (the desktop, its panels, the lock page and every app, '
          + 'sandboxed ones too) and the entries come in time order; each process keeps its own numbers, so the end of the output says the '
          + 'cursor (next: key=seq,...) that --since takes. A process that does not answer is named on stderr.',
        'Without --since only the newest 500 entries of each page come, with a line saying how many older ones are not shown; '
          + 'from --since on every entry comes in order, so --follow misses none.',
      ], [
        { flag: '--web W', about: 'Only that page' },
        { flag: '--level L', about: 'One of log, info, warn, error, debug, errors' },
        { flag: '--since S', about: 'From the last reload of acde dev (reload), from entry N on (N), or a printed cursor (key=seq,...)' },
        { flag: '--follow', about: 'Keep printing new entries' },
      ], ['acde console --level errors']),
      inspecting('network', '', 'Print the pages\' requests', [
        'The pages\' fetch / XHR / WebSocket / EventSource requests and the images, stylesheets and fonts they '
          + 'load, and how they ended.',
      ], [
        { flag: '--web W', about: 'Only that page' },
        { flag: '--failed', about: 'Only failed requests and status 400 or more' },
        { flag: '--since S', about: 'As for console: reload, N, or a cursor; a guest session without --web merges every page process' },
        { flag: '--follow', about: 'Keep printing new requests' },
      ], ['acde network --failed']),
      inspecting('pointer', '<x> <y>', 'Move the pointer to a screen point', [
        'Moves the pointer as a real move (hover, screen edges); in a host window the screen is its content area.',
      ], [], ['acde pointer 0 0']),
      inspecting('hit', '<x> <y>', 'Show what lies under a screen point', [
        'Prints the topmost window there and its part (page, title bar, desktop panel, native window), the point inside it, '
          + 'and on a page the element a click reaches (after pointer-events: none) with its parents and the '
          + 'pointer-events: none elements it passed through, as snapshot refs. A page that went away says so; ask again.',
      ], [
        { flag: '--json', about: 'The whole answer as JSON' },
      ], ['acde hit 640 360', 'acde hit 20 10 --json']),
      inspecting('render', '', 'Show the path each page draws on', [
        'For every page (or --web, --window): whether it rasters on the GPU (which adapter) or the CPU, who composes '
          + 'its glass, and one row per layer with a backdrop-filter: glass or frost, its glass group, the element, '
          + 'how it is drawn (gpu-glass, cpu-glass, cpu-glass-frosted, frost, compositor) and why it is degraded '
          + '(no-gpu, cpu-cannot-refract, group-full).',
      ], [
        { flag: '--web W', about: 'Only that page' },
        { flag: '--window W', about: 'Only the page of that window (w3)' },
        { flag: '--json', about: 'The answers as JSON' },
      ], ['acde render', 'acde render --window w2 --json']),
      inspecting('open', '<app|path|url> [path|url]', 'Open an app, or a file, folder or link with it', [
        'Opens like the desktop does (acde:open): an app by id or name; a file or folder with its default app, or with the app named first; '
          + 'an http(s) link. A word is an app, something with a / (or ./notes.md) is a path, http:// and https:// are links. '
          + 'In a guest session (--session vm) paths are the guest\'s and absolute; on the host a relative path is from the current directory. '
          + 'A single-app session has only its own app: it gets the file or link as an open-file or open-link request.',
      ], [], ['acde open files', 'acde open /home/tester/Documents/a/b', 'acde open files /home/tester/Documents/a', 'acde open https://example.com']),
      inspecting('appearance', '', 'Show or set dark or light, the glass level and reduced transparency', [
        'Without options prints the appearance; with them sets it and prints the result. In a guest session (--session vm) it changes the system '
          + 'setting itself (the same as the Settings app): the desktop, its apps and the lock page follow; the login page follows the time of day. '
          + 'In a host session it changes only this session: prefers-color-scheme, the glass level and reduced transparency '
          + 'for every page (CSS and prefers-reduced-transparency follow); a later change of the host\'s own glass setting takes the glass back.',
      ], [
        { flag: '--dark, --light', about: 'Dark or light' },
        { flag: '--glass-level N', about: '0 clear, 1 medium, 2 tinted' },
        { flag: '--reduced-transparency on|off', about: 'Opaque glass and materials (on), or back (off)' },
      ], [
        'acde appearance', 'acde appearance --dark', 'acde appearance --session vm --light --glass-level 2',
        'acde appearance --reduced-transparency on',
      ]),
      inspecting('choose', '<kind> [answer...]', 'Answer the next file picker or message box', [
        'Answers the next picker of that kind (folder, open or save) the page opens: folder (one folder), open (one or more files) or save '
          + '(the file to write). A headless session shows no picker, so answer it before the action that opens it; in '
          + 'a window the answer also takes the place of the dialog. Relative paths are from the current directory. '
          + 'button answers the next message box the runtime shows for an app\'s backend (an Electron app\'s dialog.showMessageBox) '
          + 'with the button at that index, 0 being the first.',
      ], [
        { flag: '--cancel', about: 'Answer the picker or message box as cancelled' },
        { flag: '--checked', about: 'With button: the message box\'s checkbox is checked' },
      ],
      ['acde choose folder ~/Notes', 'acde choose open a.md b.md', 'acde choose save out/report.md', 'acde choose open --cancel', 'acde choose button 1 --checked']),
      inspecting('drop', '<web> <file...>', 'Drop files onto a page', [
        'Drops files onto a web (a web name, an app id or desktop) as a drag from the system would: the page gets '
          + 'dragenter, dragover and drop with the files. Relative paths are from the current directory.',
      ], [{ flag: '--at X,Y', about: 'Where, in the page\'s CSS pixels (default: the middle of the page)' }],
      ['acde drop notes notes/today.md', 'acde drop notes a.png --at 120,300']),
      inspecting('permissions', '', 'List camera and microphone prompts', [
        'The camera and microphone prompts that wait and the decisions made (other capabilities are granted '
          + 'when declared).',
      ], [], ['acde permissions']),
      inspecting('allow', '[<prompt>|<app> <capability>]', 'Allow a waiting prompt', [
        'Allows the only waiting prompt, the one with that id (acde permissions shows it), or the one of that app '
          + 'for that capability.',
      ], [{ flag: '--all', about: 'Every waiting prompt' }], ['acde allow', 'acde allow recorder microphone']),
      inspecting('deny', '[<prompt>|<app> <capability>]', 'Deny a waiting prompt', [
        'Denies the only waiting prompt, the one with that id, or the one of that app for that capability.',
      ], [{ flag: '--all', about: 'Every waiting prompt' }], ['acde deny']),
      inspecting('revoke', '<app> <capability>', 'Take back a decision', ['Takes back a decision, so the app is asked '
        + 'again.'], [], ['acde revoke recorder microphone']),
      inspecting('action', '<app> <action> [args|-]', 'Call an action an app declares, as an agent does', [
        'Calls an action the app declares in acde.apps[].actions with args, a JSON object (- reads it from stdin; '
          + 'default {}). The app starts if it is not running; while the action runs, pending and progress lines go '
          + 'to stderr; the answer prints as JSON: {ok: true, output} or {error: {code, message}}, and an error exits 1. '
          + 'Ctrl-C cancels the action.',
        'In a session on this machine nothing approves the call (there is no system agent), so the answer has '
          + 'approved: false. no_handler: the page registered no handler for the action within 10 s (acde dev warns '
          + 'about an action the built code never names). In a session in the guest (--session vm) the system agent '
          + 'decides as for an agent\'s call, only in developer mode; the answer has untrusted: true.',
      ], [], [
        'acde action notes export \'{"format":"md"}\'',
        'echo \'{"query":"todo"}\' | acde action notes search -',
      ]),
      inspecting('call', '<target> <method> [params|-]', 'Call the session manager or the Dopame backend', [
        'Only in a session in the guest (--session vm), started by acde or on a machine with the dev packages. '
          + 'Sends one call through the session manager\'s dev connection and prints the result as JSON; params is '
          + 'JSON (- reads it from stdin). An error prints as it came, with its code, and exits with 1.',
        'The target is manager or desktop. manager calls the session manager itself; '
          + 'it lets through only what reads state and what tests need: '
          + 'apps.list, windows.screenshot, lock.status, the state methods of session, approvals.pending and '
          + 'approvals.show. desktop calls the Dopame backend over its debug connection; the backend decides what '
          + 'that role may call (look.lock, the state methods such as state.watch and desks.list, test.*) and refuses '
          + 'the sensitive ones (waiting.answer, grants.*, secrets.*).',
        'A session on this machine has no session manager and no Dopame backend: call refuses there.',
      ], [], [
        'acde call manager approvals.pending --session vm',
        'acde call desktop look.lock \'{"accent":"#d0249f"}\' --session vm',
      ]),
      inspecting('timeline', '', 'One time-ordered list of what happened, from every source', [
        'Merges, by time: in a session in the guest the guest journal (session manager, compositor, desktop backend, page '
          + 'processes; event= lines such as the launcher\'s call tracing give the kind), the pages\' console and network '
          + 'requests, and acde\'s own steps (act, input, wait, from this and earlier acde commands on the same session).',
        'The guest clock is put on the host\'s by one round trip through acdevd (the offset and the round trip are in the '
          + 'header); a guest clock that moved is marked. Each line: time, source:from, kind, text. Default: the last two minutes.',
      ], [
        { flag: '--since T / --until T', about: 'From / to: @<unix seconds>, an ISO time, or 5m / 30s ago' },
        { flag: '--source S', about: 'Only these sources, comma-separated: host, console, network, journal' },
        { flag: '--kind K', about: 'Only these kinds, comma-separated (call, invoke, log, error, fetch, act …)' },
        { flag: '--window W', about: 'Only events of this window (wN) or page (a web name or app id)' },
        { flag: '--json', about: 'The timeline as JSON' },
      ], ['acde timeline --session vm', 'acde timeline --since 30s --source journal,host --kind call,act --session vm']),
      {
        name: 'push',
        group: 'Develop',
        args: '[dir]',
        summary: 'Swap a package\'s new JS into the guest, no install',
        about: [
          'Builds the project in dir (default .) as acde build does and sends the files changed since the last push (by size '
            + 'and time) to /var/lib/acdev/overlay/<package> in the guest; the guest agent (acdev-vm agent) binds that folder over the installed package '
            + '(a new one goes to /usr/local/share/acde/packages) and reloads its apps and desktop. What pacman installed stays.',
          'A changed manifest (the acde part of package.json) is refused: install the package instead. A changed backend '
            + '(backend/, services/) is sent but runs only after the session restarts. push.json in that folder names the commit '
            + 'and whether the checkout had changes.',
        ],
        options: [
          { flag: '--session vm', about: 'Required: the guest acde started' },
          VM_DIR,
          { flag: '--reset', about: 'Take every pushed package away (acde vm provision does it first)' },
        ],
        examples: ['acde push --session vm', 'acde push ../notes --session vm', 'acde push --reset --session vm'],
      },
      inspecting('explain', '<audit id>', 'Explain why the system agent decided an operation as it did', [
        'Only in a session in the guest started by acde (--session vm): the system agent works the explanation out when asked, '
          + 'for the audit record with that id, and answers only where the acdev host key is present; a production system has none and refuses.',
        'Prints the facts it worked from, every rule of the policy in order (its text, whether it hit and why or why not), the '
          + 'action taken (and the rule that chose it, or the default), and the model\'s review when a model decided.',
      ], [
        { flag: '--json', about: 'The explanation as the system agent gave it' },
      ], ['acde explain a-1042 --session vm', 'acde explain a-1042 --session vm --json']),
      inspecting('approvals', '[show <id>]', 'List system confirms, or put one on the screen', [
        'Only in a session in the guest (--session vm). Lists the system confirms that wait for the person (id, '
          + 'operation, and whether an agent or the person asked); show <id> puts that one on the screen as the '
          + 'system confirm page, whether or not someone is at the keyboard, or after the one showing now is answered.',
        'acde does not answer them: the confirm page is a window (mode confirm in acde inspect), and allowing, '
          + 'denying and typing the password are act steps on its buttons and fields, as the person would do. '
          + 'An agent\'s request never shows by itself, and a request of the person only when the keyboard or mouse '
          + 'was used in the last 3 s, which input from acde does not count as.',
      ], [], ['acde approvals --session vm', 'acde approvals show r-12 --session vm']),
      inspecting('wait', '<condition> [args]', 'Wait until a condition holds, without a fixed delay', [
        'Conditions: page <web> (it answers; a page that is not there yet is waited for), window <w3|app|title> '
          + '[--focused] [--gone] (window --gone: every window is closed), element <text> [--gone] [--window W], '
          + 'stable [--window W | --ref R | --selector S] [--quiet MS] (the element tree, or that one element\'s place and text, '
          + 'did not change for the quiet time), network-idle [--web W] [--quiet MS] (no request open for the quiet time), '
          + 'eval <web> <expression|-> or eval --app ID | --window W <expression|-> (it turns true), service <name> [--web W].',
        'Asks again from every 100 ms up to every 500 ms. Prints on stdout, as JSON, the value it ended on (what eval gave, '
          + '{count, texts} of element, the texts stable watched, the window), and how long it took on stderr; past --timeout '
          + '(default 30000) it prints the last value and what it saw, keeps the evidence (as acde evidence does) and exits 1.',
      ], [
        { flag: '--timeout MS', about: 'How long at most (default: 30000)' },
        { flag: '--quiet MS', about: 'For stable and network-idle: how long nothing may change (default: 500)' },
        { flag: '--app ID / --window W', about: 'For eval: the page of that app, or of that window (ref or title)' },
        { flag: '--ref R / --selector S', about: 'For stable: watch one element instead of the whole tree' },
      ], ['acde wait page desktop --session vm', 'acde wait eval desktop "document.title === \'Ready\'"', 'acde wait stable --window w2']),
      inspecting('evidence', '[label]', 'Keep what the session shows now, for a failure', [
        'Writes a new folder <output>/<UTC time>-<label> (never one that is there: -2, -3 … follow) with the screen, '
          + 'the webs, the element tree with every window, the console and the network requests; in a guest session '
          + '(--session vm) also the guest journal from --since on (the manager, the compositor, the desktop backend and '
          + 'every other unit, in one time order). What could not be taken is named in <file>.error.txt and manifest.json; '
          + 'a session that does not answer still leaves the journal and the reason.',
        'In the guest it also keeps, under stuck/, the threads (name, wchan, syscall, kernel stack), the fds, the unix sockets '
          + '(with who holds the other end) and, with gdb, the user stacks of every page webs marks not answering, and of those '
          + 'named in --stuck; acde test does the same when a test fails.',
      ], [
        { flag: '-o, --output DIR', about: 'Where the folders go (default: ./.acde/evidence)' },
        { flag: '--stuck NAMES', about: 'In the guest: also these pages (web names, app ids) or pids, comma separated' },
        { flag: '--since WHEN', about: 'Journal from: @<unix seconds>, an ISO time, or <n>s / <n>m ago (default: 2m)' },
      ], ['acde evidence drag-fails --session vm --since 5m', 'acde evidence files-hangs --session vm --stuck files', 'acde evidence -o logs/batch19']),
      inspecting('stop', '', 'End the session', [
        'Ends the acde dev and its acdev-win, as closing its last window does; for one started in the background.',
      ], [], ['acde stop']),
      inspecting('devtools', '[web]', 'Open DevTools on a page', [
        'Opens the DevTools of Chrome or Edge on a page of the session: web (a web name, an app id, desktop, '
          + 'a window title, or services or a service name for the services), else the focused page. Prints the '
          + 'DevTools address; without Chrome or Edge it prints only the address to paste into one. F12 in a window '
          + 'of acde dev does the same for the page in that window (fn+F12 on a Mac keyboard), and brings its DevTools '
          + 'to the front when they are open.',
      ], [browser('to open')], ['acde devtools', 'acde devtools notes', 'acde devtools services', 'acde devtools --browser none']),
      {
        name: 'mcp',
        group: 'Agents',
        args: '',
        summary: 'Serve the session tools over MCP (stdio)',
        about: [
          'An MCP server on stdio with the session tools, and start / logs to run acde dev itself.',
          '--bundler, --load-addons and the runtime settings (from --package-dir on) go to the acde dev that start runs '
            + '(see acde dev --help).',
        ],
        options: [SESSION, VM_DIR, { ...WIN_BINARY, about: `${WIN_BINARY.about}; start runs acde dev with it` }, ...BUILD, ...RUNTIME],
        examples: ['claude mcp add acde -- acde mcp'],
      },
      {
        name: 'skills',
        group: 'Agents',
        args: '[install|remove|path]',
        summary: 'Install the acdev skill for coding agents',
        about: [
          'The acdev skill (how to build, run, inspect and test with acde, in the Agent Skills format): where it '
            + 'is installed; install links it into ~/.agents/skills and the skills directory of every agent found '
            + 'here; remove takes it away; path prints its directory.',
        ],
        options: [
          { flag: '--agent ID,...', about: 'Only for those agents' },
          { flag: '--dir DIR', about: 'Into DIR' },
          { flag: '--copy', about: 'A copy, not a link' },
        ],
        examples: ['acde skills install'],
      },
      {
        name: 'vm',
        group: 'Emulator',
        args: '<subcommand> [args]',
        summary: 'Run a Dopame OS guest under QEMU (KVM, WHPX or HVF)',
        about: [
          'fetch gets the newest Dopame OS x86_64 disk image: it downloads the published image, or, when the published ISO is '
            + 'newer, downloads the ISO and installs it into an image in a VM of its own (minutes; once per ISO). '
            + 'start boots it in the background under an overlay '
            + 'disk (the image stays as it is), opens the keeper (acdev-vm keep, which starts QEMU again after a guest reboot under '
            + 'WHPX and logs QEMU\'s events) and waits until the guest is ready; QEMU, the keeper, the viewer and acde vm dev are peers: '
            + 'each can end without ending the others, and each ends when the VM does; stop powers it off; status (running, '
            + 'restarting or not running, and the keeper and viewer), wait. keep opens the keeper again, keep --close closes it '
            + '(not under WHPX, where a reboot needs it). '
            + 'screenshot FILE.png takes the guest screen. start also puts acdevd, the device daemon (acdev-vm devd from the acdev-vm '
            + 'guest build of the same version as the host acdev-vm), in the guest; '
            + 'over vsock (Linux) or a forwarded port (elsewhere), with a fresh key each start, '
            + 'run COMMAND runs a command as root in the guest, streams its output and exits with its code '
            + '(--detach: in the background, its output in a log; kill PID stops it); shell [COMMAND] opens an '
            + 'interactive terminal (a pty that follows the window size; exits with its code); logs [SOURCE] shows the '
            + 'journal, a systemd unit, a guest file or a --detach program\'s log (--follow, --grep); dev [DIR] builds the '
            + 'Cargo project in DIR on the host (its guest profile when it has one), pushes its binaries to /opt/acdev/bin, runs them and shows their output, '
            + 'then builds, pushes and restarts again whenever a source file changes (Ctrl+C ends it; it ends with the VM and waits '
            + 'out a restart); push LOCAL [REMOTE] copies a file '
            + 'or directory in (default /opt/acdev/<name>); pull REMOTE [LOCAL] copies a guest file or directory out '
            + '(default ./<name>; into LOCAL/<name> when LOCAL is a directory); '
            + 'view opens acde\'s own window again on a guest started with --viewer, view --close closes it; '
            + 'mount mounts the --share directory at /mnt/acdev; console makes the guest kernel log to the serial '
            + 'port from the next boot; usb add IMAGE [--size SIZE] plugs a disk image in as a USB stick (a new image is made '
            + 'and formatted FAT, which needs mkfs.vfat or mkfs.exfat), usb remove [IMAGE or ID] pulls it (default: the last one), '
            + 'usb list shows them; wake wakes a guest that went to sleep (S3); '
            + 'login [USER] logs USER (default tester, password --password) in at the login page (acdes greeter login); '
            + 'smoke checks in a few minutes that the login page answers, tester logs in (a first try turned down and a second that goes in '
            + 'is the known first login after a restart), the desktop is ready and every page answers; '
            + 'a failing step keeps evidence in .acde/evidence and exits 1; '
            + 'provision sets the guest up for testing (the user, its password, greetd on the acdes '
            + 'login screen, acdes laid out by its PKGBUILD, the Dopame package) and can be run again.',
          'One folder holds one guest: its images, overlay disk, sockets and logs live in --vm-dir (default '
            + '~/.local/share/acdev/vm; on Windows %LOCALAPPDATA%\\acdev\\vm), which every subcommand takes. Needs qemu-system-x86_64, qemu-img and UEFI firmware (ACDEV_QEMU_DIR); without KVM, WHPX or HVF it emulates.',
        ],
        options: [
          { flag: '--vm-dir DIR', about: 'The folder of the guest (default ~/.local/share/acdev/vm); every subcommand takes it' },
          { flag: '--headless', about: 'start: no window (screenshots still work)' },
          {
            flag: '--arch x86_64|aarch64',
            about: 'start, fetch: the guest\'s architecture (default: the one this folder\'s guest last started with, else the '
              + 'host\'s); the other one runs emulated (TCG)',
          },
          { flag: '--cpus N', about: 'start: the guest\'s CPUs (default 4)' },
          { flag: '--memory SIZE', about: 'start: the guest\'s memory, like 8G or 4096M (default 8G)' },
          {
            flag: '--transport vsock|unix|tcp',
            about: 'start: how acde reaches acdevd: vsock (the Linux default), a forwarded Unix socket, or a forwarded loopback port '
              + '(the default elsewhere; Windows has no unix)',
          },
          { flag: '--dist URL', about: 'fetch: the release folder the images and ISOs come from (default the Dopame OS one)' },
          { ...VM_BINARY, about: `${VM_BINARY.about}; start and provision need it, the other subcommands check it when given` },
          {
            flag: '--guest PATH',
            about: 'start, provision: the acdev-vm guest build (static musl, for the guest\'s architecture) that goes into the guest; it must be '
              + 'the version of the host acdev-vm (default: the @dopame/acdev-vm-guest package)',
          },
          { flag: '--vnc', about: 'start: a VNC display on 127.0.0.1:5900 instead of a window' },
          {
            flag: '--outputs N',
            about: 'start: N displays (virtio-vga max_outputs, 1 to 16); with a window it is GTK, one tab each (SDL cannot show '
              + 'displays 1 and up)',
          },
          { flag: '--output N', about: 'screenshot: which display, from 0 (default 0)' },
          { flag: '--viewer', about: 'start: show the guest in acde\'s own window (QEMU\'s D-Bus display; Linux for now)' },
          {
            flag: '--sdl',
            about: 'start: QEMU\'s SDL window, the default window on Linux: the guest starts at 1280x800 and follows the window '
              + 'when you resize it (needs QEMU built with SDL; without it the default falls back to GTK)',
          },
          {
            flag: '--gtk',
            about: 'start: QEMU\'s GTK window instead (Linux): GTK hands its first, small window size to the guest as the preferred '
              + 'resolution, so the guest starts small until you enlarge the window',
          },
          { flag: '--share DIR', about: 'start: export DIR to the guest over 9p (then acde vm mount)' },
          {
            flag: '--tpm',
            about: 'start: give the guest a TPM 2.0 (swtpm, Linux hosts only); its state stays in the guest folder (tpm/) across starts, --fresh clears it',
          },
          { flag: '--image FILE', about: 'start: the base disk image (default: the newest fetched)' },
          { flag: '--from-iso', about: 'fetch: install the newest ISO into an image even when a published image is as new' },
          { flag: '--qcow2', about: 'fetch: download the published image even when the ISO is newer' },
          { flag: '--fresh', about: 'start: drop the guest\'s changes (overlay disk, UEFI variables) first; run provision again after it' },
          { flag: '--pkgs DIR', about: 'provision: install every *.pkg.tar.zst in DIR (acdes, dopame from the artifact site) with pacman -U, removing the old acdebin-system and acde-dopame first' },
          { flag: '--acdes DIR', about: 'provision: the acdes checkout (its PKGBUILD lays acdes out), with --acdes-bin' },
          { flag: '--acdes-bins DIR', about: 'provision: every program of the acdes guest build (what its PKGBUILD installs from target/release)' },
          { flag: '--acdes-bin FILE', about: 'provision: the acdes guest build (one program; --acdes-bins gives them all)' },
          { flag: '--system-agent-bin FILE', about: 'provision: the acdes system-agent guest build (when the acdes PKGBUILD installs it)' },
          { flag: '--proxy-bin FILE', about: 'provision: the acdes system proxy (acdes-proxy) guest build when the acdes PKGBUILD installs it' },
          { flag: '--manager-node FILE', about: 'provision: the acdes manager Node-API module (libacde_manager_node.so) when the acdes PKGBUILD installs it' },
          { flag: '--libacde DIR', about: 'provision: the libacde checkout (only its LICENSE)' },
          { flag: '--dopame DIR', about: 'provision: removed (it laid out only part of dopame); use --pkgs with the dopame package' },
          { flag: '--harness FILE', about: 'provision: the dopame-harness build' },
          { flag: '--user NAME', about: 'provision: the test user (default tester; password --password)' },
          { flag: '--password PASSWORD', about: 'provision, login, smoke: the test user\'s password (default dopame-dev)' },
          { flag: '--no-restart', about: 'provision: leave greetd running as it is' },
          { flag: '--no-wifi', about: 'provision: no simulated Wi-Fi (by default acdev-wifi.service starts two access points over mac80211_hwsim)' },
          { flag: '--no-bluetooth', about: 'provision: no simulated Bluetooth (by default acdev-bt.service starts virtual controllers through btvirt)' },
          { flag: '--btvirt FILE', about: 'provision: a btvirt build (BlueZ emulator/btvirt) for the guest; without it provision builds one in the guest' },
          { flag: '--kernel-pkgs DIR', about: 'provision: linux-ackernel-<group> packages (the build of the guest kernel version) to put back' },
          { flag: '--no-battery', about: 'provision: no simulated battery (by default acdev-battery.service sets a test_power battery to 100%, charging)' },
          { flag: '--wifi, --bluetooth, --battery', about: 'provision: deprecated, change nothing (all three are on by default)' },
          { flag: '--wait SECONDS', about: 'start: how long to wait until the guest is ready (default 300; 0: not)' },
          { flag: '--audio host|none|wav', about: 'start: the guest sound card: the host\'s speakers and microphone (default), nowhere, or <logs>/audio.wav' },
          {
            flag: '--vga virtio|std',
            about: 'start: the display device: virtio (default; resizes with the window, more displays, 3D) or std, the standard '
              + 'VGA (bochs-drm in the guest; one display, a fixed size) for sleep and wake, which the virtio GPU does not survive',
          },
          { flag: '--resolution WxH', about: 'start: the display size the guest starts with (default 1280x800)' },
          { flag: '--size SIZE', about: 'usb add: the size of a new image, like 256M or 2G (default 256M)' },
          {
            flag: '--3d auto|venus|virgl|off',
            about: 'start: 3D in the guest: auto (default; in a window venus where the host has it, else virgl; none with --headless), '
              + 'venus (Vulkan, with virgl; Linux only; needs QEMU 9.2+, host kernel 6.13+ and virglrenderer\'s render server), virgl, or off. '
              + 'venus and virgl stop with the reason when the host cannot; with them --headless renders off screen (egl-headless) and vm '
              + 'screenshot cannot read the screen',
          },
          { flag: '--close', about: 'keep, view: close the keeper or the viewer instead of opening it; the guest keeps running' },
          { flag: '--detach', about: 'run: in the background; prints its process group id' },
          { flag: '--force', about: 'kill: SIGKILL instead of SIGTERM' },
          { flag: '--follow', about: 'logs: keep showing new lines until Ctrl+C' },
          { flag: '--grep REGEX', about: 'logs: only the lines that match (ignoring case)' },
          { flag: '--lines N', about: 'logs: how many earlier lines first (default 50)' },
          { flag: '--bin A,B', about: 'dev: only these binaries of the project (default: all)' },
          { flag: '--run COMMAND', about: 'dev: what to run in the guest, with /opt/acdev/bin on PATH (default: the first binary)' },
          { flag: '--profile NAME', about: 'dev: the cargo profile (default: guest when the project has one, else release)' },
        ],
        examples: [
          'acde vm fetch', 'acde vm start --headless --share target/release', 'acde vm run -- uname -a', 'acde vm shell',
          'acde vm logs 1234 --follow --grep error',
          "acde vm dev ../acdes --bin acdes,acompositor-test-client --run 'systemctl stop greetd; acdes acompositor --card /dev/dri/card1 acompositor-test-client'",
          'acde vm screenshot screen.png', 'acde vm stop',
        ],
      },
    ]
  }

  static width(columns: number | undefined = process.stdout.columns): number {
    return columns ? Math.max(Help.MIN, Math.min(Help.MAX, columns)) : Help.WIDTH
  }

  static terminal(stream: { readonly isTTY?: boolean; readonly columns?: number } = process.stdout): number | null {
    return stream.isTTY ? Help.width(stream.columns) : null
  }

  static block(text: string | readonly string[], width: number | null, indent: string, first = indent): string[] {
    if (width === null) return [first + (typeof text === 'string' ? text : text.join(' '))]
    const [head = '', ...rest] = Help.wrap(text, width, indent)
    return [first + head.slice(indent.length), ...rest]
  }

  static wrap(text: string | readonly string[], width: number, indent: string): string[] {
    const lines: string[] = []
    let line = ''
    for (const word of typeof text === 'string' ? Help.words(text) : text) {
      if (line && Color.width(line) + 1 + Color.width(word) > width - indent.length) {
        lines.push(indent + line)
        line = word
      } else line = line ? `${line} ${word}` : word
    }
    if (line) lines.push(indent + line)
    return lines
  }

  static words(text: string): string[] {
    return text.split(/\s+/).filter(Boolean)
  }

  static unbroken(text: string): string[] {
    const tokens: string[] = []
    let previous = ''
    for (const word of Help.words(text)) {
      if (tokens.length && /[\\/]/.test(previous)) tokens[tokens.length - 1] += ` ${word}`
      else tokens.push(word)
      previous = word
    }
    return tokens
  }

  static overview(
    commands: readonly HelpCommand[], version: string, c: Palette = Color.palette(), width = Help.width(),
  ): string {
    const pad = Math.max(...commands.map((command) => command.name.length)) + 2
    const indent = ' '.repeat(pad + 2)
    const out = [`acde ${version}: build, run and test apps for Dopame`, '']
    out.push(`${c.heading('Usage:')} acde <command> [options]`)
    for (const group of Help.GROUPS) {
      out.push('', c.heading(`${group}:`))
      for (const command of commands.filter((item) => item.group === group))
        out.push(...Help.block(command.summary, width, indent, `  ${c.name(command.name.padEnd(pad))}`))
    }
    const options = [
      ['-h, --help', 'Print this help; after a command (acde new --help), print that command\'s help'],
      ['-v, --version', 'Print the versions of acde and the SDK, and of the acdev-win and acdev-vm it finds (--acdev-win / --acdev-vm PATH: those)'],
      ['--debug', 'With any command: an error prints its stack trace after its message'],
    ] as const
    const flags = ' '.repeat(17)
    out.push('', c.heading('Options:'))
    for (const [flag, about] of options) out.push(...Help.block(about, width, flags, `  ${c.option(flag.padEnd(15))}`))
    const more = `Run ${c.name('acde <command> --help')} for a command's options and examples.`
    out.push('', ...Help.wrap(more, width, ''))
    return out.join('\n')
  }

  static command(command: HelpCommand, c: Palette = Color.palette(), width = Help.width()): string {
    const usage = ['acde', command.name, command.args, command.options.length ? '[options]' : '']
      .filter(Boolean).join(' ')
    const out = [...Help.block(usage, width, ' '.repeat('Usage: '.length), `${c.heading('Usage:')} `), '']
    for (const paragraph of command.about) out.push(...Help.wrap(paragraph, width, ''))
    if (command.options.length) {
      const pad = Math.min(26, Math.max(...command.options.map((option) => option.flag.length)) + 2)
      out.push('', c.heading('Options:'))
      for (const option of command.options) {
        const first = option.flag.length + 2 > pad
        const [head = '', ...rest] = Help.wrap(option.about, width, ' '.repeat(pad + 2))
        if (first) out.push(`  ${c.option(option.flag)}`, head, ...rest)
        else out.push(`  ${c.option(option.flag.padEnd(pad))}${head.trimStart()}`, ...rest)
      }
    }
    if (command.examples.length) {
      out.push('', c.heading('Examples:'))
      for (const example of command.examples) out.push(`  ${c.dim('$')} ${example}`)
    }
    return out.join('\n')
  }
}
