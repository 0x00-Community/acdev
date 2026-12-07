import { isAbsolute, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { InspectAction, InspectNode, InspectWindow } from '@acde/api'
import { Approvals, type Wanted } from './approvals.ts'
import * as Action from './driver/action/index.ts'
import * as Call from './driver/call/index.ts'
import * as Confirms from './driver/confirms/index.ts'
import { ACTIONS, Acde, type ConsoleLevel, type DevPage } from './driver/acde.ts'
import { Format } from './driver/format.ts'
import * as Evidence from './evidence/index.ts'
import { guestCapture } from './evidence/guest.ts'
import * as Wait from './driver/wait/index.ts'
import * as Probe from './driver/probe/index.ts'
import * as Explain from './explain/index.ts'
import * as Timeline from './timeline/index.ts'
import * as HostLog from './timeline/hostlog.ts'
import { PageLogs } from './driver/logs.ts'
import type { Appearance, AppearanceChange, AttachOptions, GlassLevel, OpenTarget, PageCursor } from './driver/types.ts'
import { Png, type Image } from './driver/png.ts'
import { Screenshots, type Box } from './driver/screenshot.ts'
import type { InputEvent } from './driver/input.ts'
import { DevClient } from './session/ipc.ts'
import { Exit, Output } from './output.ts'
import { slug } from './paths.ts'
import { Runtime } from './session/runtime.ts'
import { Sessions, type Pin } from './session/sessions.ts'
import type { Machine } from './vm/machine.ts'

type Since = number | PageCursor

export type Region = { readonly ref: string } | { readonly rect: Box }

export type Choice =
  | { readonly kind: 'folder' | 'open' | 'save'; readonly paths: string[] | null }
  | { readonly kind: 'button'; readonly button: number | null; readonly checked: boolean }

export class Tools {
  static readonly COMMANDS = new Set([
    'webs', 'eval', 'shot', 'inspect', 'query', 'act', 'input', 'console', 'network', 'screen', 'pointer', 'choose', 'drop', 'permissions',
    'allow', 'deny', 'revoke', 'stop', 'open', 'appearance', 'action', 'call', 'approvals', 'evidence', 'wait', 'render', 'hit', 'explain', 'timeline',
  ])
  static readonly ANSWER = 'acde allow (or acde deny)'
  static readonly NAMING = 'name one (its id, or <app> <capability>) or pass --all'
  static readonly QUERY_LIMIT = 3000
  static readonly FOLLOW_MS = 500
  static readonly STOP_MS = 10_000
  static readonly LEVELS = new Set(['log', 'info', 'warn', 'error', 'debug', 'errors'])
  static readonly NOTHING = Exit.NOTHING
  static readonly NEEDS: Readonly<Record<string, string>> = {
    type: 'the text to type', settext: 'the text to set', key: 'the keys to press', select: 'the option to select',
    drag: 'the ref to drop on', move: 'where to, in screen x,y', resize: 'the size, WxH',
  }
  static readonly EXAMPLE: Readonly<Record<string, string>> = {
    type: '"hello"', settext: '"hello"', key: '"ctrl+a backspace"', select: '"high"', drag: 'w1.12', move: '100,80',
    resize: '800x600',
  }
  static readonly NO_WINDOW = /^no window w\d+$/
  static readonly REF = /^w\d+(\.\S+)?$/

  static async #windowed<T>(acde: Acde, ask: () => Promise<T>): Promise<T> {
    try {
      return await ask()
    } catch (error) {
      const said = error instanceof Error ? error.message : String(error)
      if (!Tools.NO_WINDOW.test(said)) throw error
      throw new Error(`${said}${await Tools.#windows(acde)}`)
    }
  }

  static async #windows(acde: Acde): Promise<string> {
    const windows = await acde.windows().catch(() => [])
    if (!windows.length) return '; there are no windows'
    const name = (w: (typeof windows)[number]) =>
      w.kind === 'desktop' ? 'desktop' : JSON.stringify(w.title ?? w.app ?? '')
    const named = windows.map((w) => `${w.ref} ${name(w)}`)
    return `; the windows: ${named.join(', ')} (acde inspect lists them)`
  }

  static #events(text: string): InputEvent[] {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (error) {
      throw new Error(`input: the events are a JSON array (${(error as Error).message}) (acde input --help)`)
    }
    if (!Array.isArray(parsed) || !parsed.length || !parsed.every((e) => e && typeof e === 'object' && typeof e.type === 'string'))
      throw new Error('input: the events are a non-empty JSON array of objects with a type (acde input --help)')
    return parsed as InputEvent[]
  }

  static choice(args: readonly string[], cancel: boolean, checked = false): Choice {
    const [kind, ...paths] = args
    if (kind === 'button') {
      if (cancel) {
        if (paths.length || checked) throw new Error('choose button: --cancel takes no index and no --checked (acde choose --help)')
        return { kind, button: null, checked: false }
      }
      if (paths.length !== 1 || !/^\d+$/.test(paths[0]!)) throw new Error("choose button: give the button's index (0 is the first), or --cancel (acde choose --help)")
      return { kind, button: Number(paths[0]), checked }
    }
    if (checked) throw new Error('choose: --checked goes with button (acde choose --help)')
    if (kind !== 'folder' && kind !== 'open' && kind !== 'save') {
      throw new Error(`choose: ${kind} is not a picker; give folder, open, save or button (acde choose --help)`)
    }
    if (cancel) {
      if (paths.length) throw new Error('choose: --cancel takes no paths (acde choose --help)')
      return { kind, paths: null }
    }
    if (!paths.length) throw new Error(`choose ${kind}: give the ${kind === 'open' ? 'files' : kind === 'folder' ? 'folder' : 'file'} to answer, ` +
      'or --cancel (acde choose --help)')
    if (kind !== 'open' && paths.length > 1) throw new Error(`choose ${kind}: one path, not ${paths.length} (acde choose --help)`)
    return { kind, paths }
  }

  static at(text: string | undefined): [number, number] | undefined {
    if (text === undefined) return undefined
    const point = text.split(',').map((v) => Number(v.trim()))
    if (point.length !== 2 || !point.every(Number.isFinite)) throw Output.option('drop', 'at', text, 'X,Y in the page\'s CSS pixels')
    return point as [number, number]
  }

  static region(command: string, flags: ReadonlyMap<string, string>): Region | null {
    const ref = flags.get('ref')
    const rect = flags.get('rect')
    if (ref !== undefined && rect !== undefined) throw new Error(`${command}: give --ref or --rect, not both (acde ${command} --help)`)
    if (ref !== undefined) {
      if (!Tools.REF.test(ref)) throw Output.option(command, 'ref', ref, 'an element or window ref, like w3.12 or w3 (acde inspect lists them)')
      return { ref }
    }
    if (rect === undefined) return null
    const box = Screenshots.rect(rect)
    if (!box) throw Output.option(command, 'rect', rect, 'X,Y,W,H in logical pixels, W and H above 0')
    return { rect: box }
  }

  static async crop(acde: Acde, web: string | null, region: Region): Promise<Image> {
    const windows = await acde.windows()
    const within = web === null ? null : Tools.#windowOf(windows, (await acde.webs()).find((w) => w.name === web)?.window, web)
    const shot = within ? await acde.screenshot(web!) : await acde.screen()
    const image = Png.decode(shot.png)
    const frame = within?.rect ?? Screenshots.screenFrame(windows.find((w) => w.kind === 'desktop')?.rect, image)
    const [fx, fy] = within ? frame : [0, 0]
    const target = 'rect' in region
      ? ([region.rect[0] + fx, region.rect[1] + fy, region.rect[2], region.rect[3]] as const)
      : await Tools.#rectOf(acde, windows, region.ref, within)
    const what = 'rect' in region ? `--rect ${region.rect.join(',')}` : region.ref
    return Screenshots.within(image, frame, target, what)
  }

  static #saved(image: Image, path: string): string {
    Screenshots.save(image, path)
    return path
  }

  static #windowOf(windows: readonly InspectWindow[], id: number | undefined, web: string): InspectWindow {
    const window = windows.find((w) => w.id === id)
    if (!window) throw new Error(`${web}: no window with a page by this name (acde webs lists them)`)
    return window
  }

  static async #rectOf(acde: Acde, windows: readonly InspectWindow[], ref: string, within: InspectWindow | null): Promise<Box> {
    const windowRef = ref.split('.')[0]!
    const window = windows.find((w) => w.ref === windowRef)
    if (!window) throw new Error(`no window ${windowRef}${await Tools.#windows(acde)}`)
    if (within && window.id !== within.id)
      throw new Error(`${ref} is in ${window.ref}, not in this web's window ${within.ref}; acde screen --ref ${ref} takes it`)
    if (ref === windowRef) return window.rect
    const snapshot = await acde.snapshot({ ref, limit: 20 })
    const node = Tools.#find(snapshot.trees[windowRef] ?? [], ref)
    if (!node) {
      const why = 'scrolled out of view, in a hidden part, or gone (acde inspect --find TEXT gives the current refs)'
      throw new Error(`${ref} is not on the screen: ${why}`)
    }
    if (!node.rect) throw new Error(`${ref} has no position on the screen`)
    return node.rect
  }

  static #find(nodes: readonly InspectNode[], ref: string): InspectNode | null {
    for (const node of nodes) {
      if (node.ref === ref) return node
      const found = Tools.#find(node.children ?? [], ref)
      if (found) return found
    }
    return null
  }

  static opening(args: readonly string[]): OpenTarget {
    const link = (text: string) => /^[a-z][a-z0-9+.-]*:\/\//i.test(text)
    const pathy = (text: string) => /[\\/]/.test(text) || text === '.' || text === '..'
    const [first, second] = args
    if (second === undefined) {
      if (link(first!)) return { url: first! }
      return pathy(first!) ? { path: first! } : { name: first! }
    }
    if (pathy(first!) || link(first!)) throw new Error(`open: ${first} is not an app; give the app first, then the path or link (acde open --help)`)
    return link(second) ? { name: first!, url: second } : { name: first!, path: second }
  }

  static located(given: OpenTarget, guest: boolean, base = process.cwd()): OpenTarget {
    if (given.url !== undefined && !/^https?:\/\//i.test(given.url)) throw new Error(`open: ${given.url}: only http and https links (acde open --help)`)
    if (given.path === undefined || isAbsolute(given.path)) return given
    if (guest) throw new Error(`open: ${given.path}: a path in the guest is absolute, like /home/tester/Documents (acde open --help)`)
    return { ...given, path: resolve(base, given.path) }
  }

  static readonly GLASS: readonly GlassLevel[] = ['clear', 'medium', 'tinted']

  static appearing(flags: ReadonlyMap<string, string>): AppearanceChange {
    if (flags.has('dark') && flags.has('light')) throw new Error('appearance: give --dark or --light, not both (acde appearance --help)')
    const scheme = flags.has('dark') ? 'dark' : flags.has('light') ? 'light' : undefined
    const transparency = flags.get('reduced-transparency')
    if (transparency !== undefined && transparency !== 'on' && transparency !== 'off')
      throw Output.option('appearance', 'reduced-transparency', transparency, 'on or off')
    const level = flags.get('glass-level')
    const glass = level === undefined ? undefined : Tools.GLASS[/^[0-2]$/.test(level) ? Number(level) : -1]
    if (level !== undefined && !glass) throw Output.option('appearance', 'glass-level', level, '0 (clear), 1 (medium) or 2 (tinted)')
    return {
      ...(scheme && { scheme }),
      ...(glass && { glass }),
      ...(transparency !== undefined && { reducedTransparency: transparency === 'on' }),
    }
  }

  static appearanceLine(now: Appearance): string {
    const level = Tools.GLASS.indexOf(now.glass)
    const emulated = now.emulated ? ' (this session only; the system setting is unchanged)' : ''
    const scheme = now.scheme ?? 'no preference'
    return `${scheme}, glass level ${level} (${now.glass}), reduced transparency ${now.reducedTransparency ? 'on' : 'off'}${emulated}`
  }

  static async #calling(args: readonly string[]): Promise<{ to: Call.CallTarget; method: string; params: unknown }> {
    const to = Call.target(args[0]!)
    const text = args[2] === '-' ? await Runtime.readStdin() : args[2]
    return { to, method: args[1]!, params: Call.params(text) }
  }

  static async #act(acde: Acde, app: string, action: string, given: Record<string, unknown> | undefined): Promise<number> {
    const stop = new AbortController()
    const interrupted = () => stop.abort()
    process.on('SIGINT', interrupted)
    try {
      const answer = await acde.action(app, action, given, { update: (update) => console.error(Action.updateLine(update)), signal: stop.signal })
      console.log(JSON.stringify(answer, null, 2))
      return Action.failed(answer) ? 1 : 0
    } finally {
      process.off('SIGINT', interrupted)
    }
  }

  static showing(args: readonly string[]): string | null {
    if (args.length === 0) return null
    if (args[0] === 'show' && args[1]) return args[1]
    throw new Error(`approvals: ${args.join(' ')}: give nothing to list, or show <id> (acde approvals --help)`)
  }

  static missing(text: string): string | null {
    const gone = /^(element|window) \S+ is gone$/.exec(text)
    return gone ? `there is no such ${gone[1]} (any more); acde inspect --find TEXT gives the current refs` : null
  }

  static async run(command: string, args: readonly string[], flags: ReadonlyMap<string, string>): Promise<number> {
    const session = Tools.pid(flags.get('session'), command)
    if (command === 'evidence') return await Tools.#evidence(session, args[0], flags)
    if (command === 'act' && !ACTIONS.includes(args[1] as InspectAction))
      throw new Error(`act: ${args[1]} is not an action (${ACTIONS.join(', ')}) (acde act --help)`)
    const needs = command === 'act' && args[2] === undefined ? Tools.NEEDS[args[1]!] : undefined
    if (needs) {
      throw new Error(`act: ${args[1]} needs ${needs}: acde act ${args[0]} ${args[1]} ${Tools.EXAMPLE[args[1]!]}`)
    }
    const events = command === 'input' ? Tools.#events(args[1] === '-' ? await Runtime.readStdin() : args[1]!) : []
    const level = flags.get('level')
    if (command === 'console' && level !== undefined && !Tools.LEVELS.has(level))
      throw Output.option('console', 'level', level, `one of ${[...Tools.LEVELS].join(', ')}`)
    const start = flags.get('since')
    if (command !== 'timeline' && start !== undefined && start !== 'reload' && !/^[1-9]\d*$/.test(start) && !PageLogs.cursor(start))
      throw Output.option(command, 'since', start, 'reload, the number of an entry, or the next a merged answer printed (key=seq,...)')
    const limit = command === 'query' ? Tools.#limit(flags.get('limit')) : undefined
    const wanted = command === 'allow' || command === 'deny' ? Tools.wanted(command, args, flags) : {}
    const choice = command === 'choose' ? Tools.choice(args, flags.has('cancel'), flags.has('checked')) : null
    const at = command === 'drop' ? Tools.at(flags.get('at')) : undefined
    const region = command === 'shot' || command === 'screen' ? Tools.region(command, flags) : null
    const opening = command === 'open' ? Tools.opening(args) : null
    const appearance = command === 'appearance' ? Tools.appearing(flags) : null
    const calling = command === 'call' ? await Tools.#calling(args) : null
    const acting = command === 'action' ? Action.args(args[2] === '-' ? await Runtime.readStdin() : args[2]) : undefined
    const showing = command === 'approvals' ? Tools.showing(args) : null
    const waiting = command === 'wait' ? Wait.fromArgs(await Tools.#stdinCode(args, flags), flags) : null
    if (command === 'stop') return await Tools.#stop(session)
    const say = (line: string) => console.error(line)
    const acde = await Acde.attach(Tools.attaching(session, flags, say))
    HostLog.follow(acde, Timeline.hostLog(acde))
    try {
      switch (command) {
        case 'timeline': {
          const { window, filter } = Timeline.fromFlags(flags, Evidence.since)
          const timeline = await Timeline.collect(acde, window, filter)
          console.log(flags.has('json') ? Timeline.json(timeline) : Timeline.text(timeline))
          return 0
        }
        case 'webs': {
          const { webs, locked } = await acde.webList()
          console.log(Format.webs(webs, locked))
          for (const line of await Approvals.waiting(acde, Tools.ANSWER)) console.log(line)
          return 0
        }
        case 'permissions':
          console.log(Format.permissions(await acde.permissions()))
          return 0
        case 'allow':
        case 'deny':
          console.log(await Approvals.answer(acde, wanted, command === 'allow', Tools.NAMING))
          return 0
        case 'revoke':
          console.log(await Approvals.revoke(acde, args[0]!, args[1]!))
          return 0
        case 'eval': {
          const code = args[1] === '-' ? await Runtime.readStdin() : args[1]!
          console.log(JSON.stringify((await acde.evaluate(args[0]!, code)) ?? null, null, 2))
          return 0
        }
        case 'shot': {
          const path = resolve(flags.get('output') ?? `${slug(args[0]!)}.png`)
          if (region) console.log(Tools.#saved(await Tools.crop(acde, args[0]!, region), path))
          else console.log((await acde.screenshot(args[0]!, { path })).path)
          return 0
        }
        case 'inspect': {
          const find = flags.get('find')
          const snapshot = await Tools.#windowed(acde, () => acde.snapshot({
            ...(flags.has('window') && { window: flags.get('window')! }),
            ...(find !== undefined && { find }),
            ...(flags.has('all') && { all: true }),
            ...(flags.has('offscreen') && { offscreen: true }),
          }))
          if (find === undefined) {
            console.log(snapshot.text)
            return 0
          }
          const found = Format.found(snapshot, find)
          if (found.length) {
            console.log(found.join('\n'))
            return 0
          }
          const hint = flags.has('offscreen') ? '' : '; elements scrolled out of view need --offscreen'
          console.error(`acde: no element's name or value contains ${JSON.stringify(find.trim())}${hint}`)
          return Tools.NOTHING
        }
        case 'query': {
          const found = await Tools.#windowed(acde, () => acde.query({
            selector: args[0]!,
            ...(flags.has('window') && { window: flags.get('window')! }),
            ...(flags.has('ref') && { ref: flags.get('ref')! }),
            ...(limit !== undefined && { limit }),
          }))
          if (!found.count) {
            console.error(`acde: ${Format.matches(found, args[0]!)}`)
            return Tools.NOTHING
          }
          console.log(Format.matches(found, args[0]!))
          return 0
        }
        case 'input': {
          const result = await acde.input(args[0]!, events)
          if (result.ok) console.log(result.text)
          else console.error(`acde: input ${args[0]}: ${result.text}`)
          return result.ok ? 0 : 1
        }
        case 'act': {
          const result = await acde.act(args[0]!, args[1] as InspectAction, args[2])
          if (result.ok) console.log(result.text)
          else {
            const told = Tools.missing(result.text) ?? result.text
            const listed = Tools.NO_WINDOW.test(told) ? await Tools.#windows(acde) : ''
            console.error(`acde: act ${args[0]}: ${told}${listed}`)
          }
          return result.ok ? 0 : 1
        }
        case 'console': {
          const options = {
            ...(flags.has('web') && { web: flags.get('web')! }),
            ...(level !== undefined && { level: level as ConsoleLevel | 'errors' }),
          }
          const read = (since: Since) => acde.console({ ...options, ...(since && { since }) })
          const from = Tools.#since(start, acde.session.reloaded?.console)
          return await Tools.#follow(flags.has('follow'), from, read, Format.console, 'console entries')
        }
        case 'network': {
          const options = {
            ...(flags.has('web') && { web: flags.get('web')! }),
            ...(flags.has('failed') && { failed: true }),
          }
          const read = (since: Since) => acde.network({ ...options, ...(since && { since }) })
          const from = Tools.#since(start, acde.session.reloaded?.network)
          return await Tools.#follow(flags.has('follow'), from, read, Format.request, 'requests')
        }
        case 'appearance':
          console.log(Tools.appearanceLine(await acde.appearance(appearance!)))
          return 0
        case 'open': {
          const result = await acde.openWith(Tools.located(opening!, acde.guest))
          console.log(result.text)
          return result.ok ? 0 : 1
        }
        case 'screen': {
          const path = resolve(flags.get('output') ?? 'screen.png')
          if (region) console.log(Tools.#saved(await Tools.crop(acde, null, region), path))
          else console.log((await acde.screen({ path })).path)
          return 0
        }
        case 'choose': {
          if (choice!.kind === 'button') {
            const { button, checked } = choice!
            await acde.chooseButton(button, checked)
            console.log(`the next message box ${button === null ? 'is cancelled' : `answers button ${button}${checked ? ' with its checkbox checked' : ''}`}`)
            return 0
          }
          const { kind, paths } = choice!
          if (kind === 'folder') await acde.chooseFolder(paths?.[0] ?? null)
          else if (kind === 'open') await acde.chooseFiles(paths)
          else await acde.chooseSaveFile(paths?.[0] ?? null)
          const what = paths === null ? 'cancels it' : `answers ${paths.map((p) => resolve(p)).join(', ')}`
          console.log(`the next ${kind === 'open' ? 'file' : kind} picker ${what}`)
          return 0
        }
        case 'drop': {
          const dropped = await acde.drop(args.slice(1), { web: args[0]!, ...(at && { x: at[0], y: at[1] }) })
          console.log(`dropped ${dropped.files.length} file${dropped.files.length === 1 ? '' : 's'} onto ${dropped.web}`)
          return 0
        }
        case 'action':
          return await Tools.#act(acde, args[0]!, args[1]!, acting)
        case 'call': {
          const { to, method, params } = calling!
          console.log(JSON.stringify((await acde.call(to, method, params)) ?? null, null, 2))
          return 0
        }
        case 'wait':
          return await Tools.#wait(acde, waiting!)
        case 'approvals':
          console.log(showing ? await Confirms.show(acde, showing) : Confirms.listed(await Confirms.pending(acde)))
          return 0
        case 'render': {
          const answers = await Probe.renders(acde, Probe.wanted(flags))
          console.log(flags.has('json') ? JSON.stringify(answers, null, 2) : Probe.renderText(answers))
          return 0
        }
        case 'explain': {
          const explained = await Explain.explain(acde, args[0]!)
          console.log(flags.has('json') ? JSON.stringify(explained, null, 2) : Explain.text(args[0]!, explained))
          return 0
        }
        case 'hit': {
          const { x, y } = Probe.point(args)
          const hit = await acde.hit(x, y)
          console.log(flags.has('json') ? JSON.stringify(hit, null, 2) : Probe.hitText(hit))
          return 0
        }
        case 'pointer': {
          const [x, y] = args.map(Number) as [number, number]
          if (!Number.isFinite(x) || !Number.isFinite(y))
            throw new Error(`pointer: ${args.join(' ')}: x and y are numbers (acde pointer --help)`)
          const at = await acde.pointer(x, y)
          console.log(`the pointer is at ${at.x}, ${at.y}`)
          return 0
        }
        default:
          throw new Error(`no tool ${command}`)
      }
    } finally {
      await acde.close()
    }
  }

  static async #wait(acde: Acde, { condition, timeout }: Wait.WaitArgs): Promise<number> {
    const since = new Date()
    const noted = (ok: boolean, text: string) =>
      HostLog.append(Timeline.hostLog(acde), { at: since.getTime(), ms: Date.now() - since.getTime(), ok, title: `wait ${Wait.describe(condition)}`, text })
    try {
      const { ms, seen, value } = await acde.waitFor(condition, timeout)
      noted(true, seen)
      console.error(`acde: waited ${ms} ms for ${Wait.describe(condition)}: ${seen}`)
      console.log(JSON.stringify(value ?? null))
      return 0
    } catch (error) {
      if (!(error instanceof Wait.WaitTimeout)) throw error
      noted(false, error.seen)
      const capture = {
        root: resolve(Evidence.DEFAULT_ROOT), label: `wait-${condition.kind}`, since, error,
        ...guestCapture(acde.vm), timeline: Timeline.since(acde),
      }
      console.error(`acde: ${error.message}`)
      console.log(JSON.stringify(error.value ?? null))
      console.error(`acde: ${Evidence.summary(await Evidence.keep(acde, capture))}`)
      return 1
    }
  }

  static async #stdinCode(args: readonly string[], flags: ReadonlyMap<string, string>): Promise<readonly string[]> {
    if (args[0] !== 'eval') return args
    const at = flags.has('app') || flags.has('window') ? 1 : 2
    return args[at] === '-' ? [...args.slice(0, at), await Runtime.readStdin()] : args
  }

  static async #evidence(session: Pin | undefined, label: string | undefined, flags: ReadonlyMap<string, string>): Promise<number> {
    const from = Evidence.since(flags.get('since'), new Date())
    const say = (line: string) => console.error(line)
    let failed: unknown
    const acde = await Acde.attach(Tools.attaching(session, flags, say)).catch((error: unknown) => {
      failed = error
      return null
    })
    const root = resolve(flags.get('output') ?? Evidence.DEFAULT_ROOT)
    const stuckOf = (flags.get('stuck') ?? '').split(',').map((name) => name.trim()).filter(Boolean)
    if (stuckOf.length && session !== Sessions.VM) throw new Error('evidence --stuck: only in the guest (--session vm): acdev-agent reads the processes there')
    const vm = session === Sessions.VM ? acde?.vm ?? await Tools.#machine(flags) : null
    const { journal, stuck } = guestCapture(vm)
    try {
      const timeline = acde ? Timeline.since(acde) : null
      const capture = { root, label: label ?? 'evidence', since: from, journal, stuck, stuckOf, timeline, ...(failed !== undefined && { error: failed }) }
      const kept = await Evidence.keep(acde, capture)
      console.log(Evidence.summary(kept))
      return kept.items.some((item) => item.ok) ? 0 : 1
    } finally {
      await acde?.close()
    }
  }

  static async #stop(pid: Pin | undefined): Promise<number> {
    if (pid === Sessions.VM) throw new Error('stop: the session in the guest ends when its user logs out; acde vm stop stops the guest')
    const session = await Sessions.find(process.cwd(), pid, (line) => console.error(line))
    const link = await DevClient.connect(session.endpoint).catch(() => null)
    if (!link) {
      Sessions.remove(session.pid)
      throw new Error(`acde dev ${session.pid} is gone (nothing answers on ${session.endpoint})`)
    }
    link.send({ type: 'quit' })
    const timer = new AbortController()
    try {
      await Promise.race([link.closed, sleep(Tools.STOP_MS, null, { signal: timer.signal }).catch(() => null)])
    } finally {
      timer.abort()
    }
    link.close()
    const until = Date.now() + Tools.STOP_MS
    while (Sessions.alive(session.pid) && Date.now() < until) await sleep(50)
    if (Sessions.alive(session.pid)) {
      try {
        process.kill(session.pid, 'SIGTERM')
      } catch {}
      console.error(`acde: acde dev ${session.pid} did not end within ${Tools.STOP_MS / 1000} s of quit; ended it`)
    }
    Sessions.remove(session.pid)
    console.log(`acde: stopped acde dev ${session.pid}`)
    return 0
  }

  static async #follow<T>(
    follow: boolean,
    from: Since,
    read: (since: Since) => Promise<DevPage<T>>,
    line: (entry: T) => string,
    what: string,
  ): Promise<number> {
    let since = from
    for (let first = true; ; first = false) {
      const page = await read(since)
      for (const failed of page.failed ?? []) console.error(`acde: ${failed}`)
      if (page.dropped) console.log(`… ${page.dropped} older entries were dropped`)
      if (page.skipped) console.log(`… ${page.skipped} older entries are not shown (--since 1 lists them from the start)`)
      for (const entry of page.entries) console.log(line(entry))
      if (first && !page.dropped && !page.skipped && !page.entries.length) {
        console.error(`acde: no ${what}${from ? ' in that range' : ''}${follow ? ' yet; waiting for new ones' : ''}`)
      }
      since = page.cursor ?? page.next
      if (page.more) continue
      if (follow) {
        await sleep(Tools.FOLLOW_MS)
        continue
      }
      if (page.cursor) console.error(`acde: next: ${PageLogs.shown(page.cursor)} (--since takes it)`)
      return 0
    }
  }

  static #since(value: string | undefined, reloaded: number | undefined): Since {
    if (value === undefined) return 0
    if (value === 'reload') return reloaded ?? 0
    return /^[1-9]\d*$/.test(value) ? Number(value) : (PageLogs.cursor(value) ?? 0)
  }

  static wanted(command: string, args: readonly string[], flags: ReadonlyMap<string, string>): Wanted {
    const [first, second] = args
    const hint = `(acde ${command} --help)`
    if (flags.has('all')) {
      if (first === undefined) return { all: true }
      throw new Error(`${command}: --all answers every waiting prompt; leave the prompt out ${hint}`)
    }
    if (first === undefined) return {}
    if (second !== undefined) return { app: first, capability: second }
    if (/^\d+$/.test(first)) return { prompt: Number(first) }
    const listed = 'acde permissions lists them'
    throw new Error(`${command}: ${first} is not a prompt id (${listed}); or give <app> <capability> ${hint}`)
  }

  static #limit(value: string | undefined): number | undefined {
    if (value === undefined) return undefined
    const most = Tools.QUERY_LIMIT
    const limit = /^\d+$/.test(value) ? Number(value) : NaN
    if (limit >= 1 && limit <= most) return limit
    throw Output.option('query', 'limit', value, `how many elements to list at most, 1 to ${most}`)
  }

  static attaching(session: Pin | undefined, flags: ReadonlyMap<string, string>, say: (line: string) => void): AttachOptions {
    return { say, ...(session !== undefined && { session }), ...(flags.has('vm-dir') && { vmDir: flags.get('vm-dir')! }) }
  }

  static async #machine(flags: ReadonlyMap<string, string>): Promise<Machine> {
    const { Machine } = await import('./vm/machine.ts')
    return new Machine(flags.has('vm-dir') ? { dir: flags.get('vm-dir')! } : {})
  }

  static pid(value: string, command: string): Pin
  static pid(value: string | undefined, command: string): Pin | undefined
  static pid(value: string | undefined, command: string): Pin | undefined {
    if (value === undefined) return undefined
    if (value === Sessions.VM) return Sessions.VM
    const pid = Number(value)
    if (Number.isInteger(pid) && pid > 0) return pid
    throw Output.option(command, 'session', value, 'the process id of an acde dev, or vm for the session in the guest of acde vm')
  }
}
