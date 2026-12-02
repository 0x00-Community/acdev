import type { EventEmitter as NodeEmitter } from 'node:events'
import type { MenuNode } from '../protocol.ts'
import { note } from './report.ts'
import type { BrowserWindow, MenuHost, Windows } from './windows.ts'

const { EventEmitter } = process.getBuiltinModule('node:events')

type Click = (item: MenuItem, window: BrowserWindow | undefined, event: object) => void

export interface RoleActions {
  run(role: string, window: BrowserWindow | null): boolean
}

let nextId = 1

export class MenuItem {
  readonly id: string
  label: string
  type: 'normal' | 'separator' | 'submenu' | 'checkbox' | 'radio'
  role: string | null
  accelerator: string | null
  enabled: boolean
  visible: boolean
  checked: boolean
  submenu: Menu | null
  click: Click | null
  sublabel: string
  toolTip: string
  icon: unknown
  registerAccelerator: boolean
  commandId: number
  userAccelerator: null = null
  menu: Menu | null = null

  constructor(options: Record<string, unknown>) {
    const submenu = options['submenu']
    this.commandId = nextId++
    this.id = typeof options['id'] === 'string' ? options['id'] : `item-${this.commandId}`
    this.role = typeof options['role'] === 'string' ? options['role'] : null
    this.submenu = submenu instanceof Menu ? submenu : Array.isArray(submenu) ? Menu.buildFromTemplate(submenu) : null
    if (!this.submenu && this.role) this.submenu = Menu.roleMenu(this.role)
    this.type = (typeof options['type'] === 'string' ? options['type'] : this.submenu ? 'submenu' : 'normal') as MenuItem['type']
    this.label = typeof options['label'] === 'string' ? options['label'] : Menu.roleLabel(this.role)
    this.accelerator = typeof options['accelerator'] === 'string' ? options['accelerator'] : Menu.roleAccelerator(this.role)
    this.enabled = options['enabled'] !== false
    this.visible = options['visible'] !== false
    this.checked = options['checked'] === true
    this.click = typeof options['click'] === 'function' ? (options['click'] as Click) : null
    this.sublabel = typeof options['sublabel'] === 'string' ? options['sublabel'] : ''
    this.toolTip = typeof options['toolTip'] === 'string' ? options['toolTip'] : ''
    this.icon = options['icon'] ?? null
    this.registerAccelerator = options['registerAccelerator'] !== false
    if (this.submenu) this.submenu.parentItem = this
  }

  static registers(registerAccelerator: boolean, platform: string): boolean {
    return registerAccelerator || platform === 'darwin'
  }

  node(): MenuNode {
    return {
      id: this.id,
      label: this.label,
      type: this.type,
      accelerator: this.accelerator,
      registerAccelerator: MenuItem.registers(this.registerAccelerator, process.platform),
      enabled: this.enabled,
      visible: this.visible,
      checked: this.checked,
      role: this.role,
      submenu: this.submenu ? this.submenu.nodes() : null,
    }
  }
}

export class Menu extends (EventEmitter as unknown as new () => NodeEmitter) implements MenuHost {
  static #application: Menu | null | undefined = undefined
  static #windows: Windows | null = null
  static #roles: RoleActions | null = null
  readonly items: MenuItem[] = []
  parentItem: MenuItem | null = null

  static attach(windows: Windows, roles: RoleActions): void {
    Menu.#windows = windows
    Menu.#roles = roles
  }

  static buildFromTemplate(template: readonly unknown[]): Menu {
    if (!Array.isArray(template)) throw new TypeError('Invalid template for Menu: Menu template must be an array')
    const menu = new Menu()
    for (const entry of template) menu.append(entry instanceof MenuItem ? entry : new MenuItem(entry as Record<string, unknown>))
    return menu
  }

  static setApplicationMenu(menu: Menu | null): void {
    Menu.#application = menu
    for (const window of Menu.#windows?.all() ?? []) window.pushMenu()
  }

  static getApplicationMenu(): Menu | null {
    if (Menu.#application === undefined) Menu.#application = Menu.defaultMenu()
    return Menu.#application
  }

  static sendActionToFirstResponder(): void {}

  static defaultMenu(): Menu {
    return Menu.buildFromTemplate([{ role: 'fileMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }])
  }

  static roleMenu(role: string): Menu | null {
    const lower = role.toLowerCase()
    const template: Record<string, unknown[]> = {
      appmenu: [{ role: 'about' }, { type: 'separator' }, { role: 'hide' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }],
      filemenu: [{ role: process.platform === 'darwin' ? 'close' : 'quit' }],
      editmenu: [
        { role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' },
        { role: 'delete' }, { type: 'separator' }, { role: 'selectAll' },
      ],
      viewmenu: [
        { role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' }, { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' },
      ],
      windowmenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'close' }],
      help: [],
    }
    const entries = template[lower]
    return entries ? Menu.buildFromTemplate(entries) : null
  }

  static roleLabel(role: string | null): string {
    if (!role) return ''
    const labels: Record<string, string> = {
      undo: 'Undo', redo: 'Redo', cut: 'Cut', copy: 'Copy', paste: 'Paste', pasteandmatchstyle: 'Paste and Match Style',
      delete: 'Delete', selectall: 'Select All', reload: 'Reload', forcereload: 'Force Reload', toggledevtools: 'Toggle Developer Tools',
      resetzoom: 'Actual Size', zoomin: 'Zoom In', zoomout: 'Zoom Out', togglefullscreen: 'Toggle Full Screen', minimize: 'Minimize',
      zoom: 'Zoom', close: 'Close Window', quit: 'Quit', about: 'About', hide: 'Hide', hideothers: 'Hide Others', unhide: 'Show All',
      front: 'Bring All to Front', appmenu: 'App', filemenu: 'File', editmenu: 'Edit', viewmenu: 'View', windowmenu: 'Window',
      help: 'Help', window: 'Window', services: 'Services', togglespellchecker: 'Check Spelling While Typing', sharemenu: 'Share',
      recentdocuments: 'Open Recent', clearrecentdocuments: 'Clear Menu', startspeaking: 'Start Speaking', stopspeaking: 'Stop Speaking',
      showsubstitutions: 'Show Substitutions', togglesmartquotes: 'Smart Quotes', toggletabbar: 'Show Tab Bar',
    }
    return labels[role.toLowerCase()] ?? role
  }

  static roleAccelerator(role: string | null): string | null {
    if (!role) return null
    const keys: Record<string, string> = {
      undo: 'CommandOrControl+Z', redo: process.platform === 'darwin' ? 'Shift+CommandOrControl+Z' : 'CommandOrControl+Y',
      cut: 'CommandOrControl+X', copy: 'CommandOrControl+C', paste: 'CommandOrControl+V', selectall: 'CommandOrControl+A',
      reload: 'CommandOrControl+R', forcereload: 'Shift+CommandOrControl+R', resetzoom: 'CommandOrControl+0',
      zoomin: 'CommandOrControl+Plus', zoomout: 'CommandOrControl+-', minimize: 'CommandOrControl+M', close: 'CommandOrControl+W',
      quit: process.platform === 'darwin' ? 'CommandOrControl+Q' : 'Ctrl+Q',
      togglefullscreen: process.platform === 'darwin' ? 'Control+Command+F' : 'F11',
    }
    return keys[role.toLowerCase()] ?? null
  }

  append(item: MenuItem): void {
    item.menu = this
    this.items.push(item)
  }

  insert(position: number, item: MenuItem): void {
    item.menu = this
    this.items.splice(position, 0, item)
  }

  getMenuItemById(id: string): MenuItem | null {
    for (const item of this.items) {
      if (item.id === id) return item
      const inner = item.submenu?.getMenuItemById(id)
      if (inner) return inner
    }
    return null
  }

  nodes(): MenuNode[] {
    return this.items.filter((item) => item.visible).map((item) => item.node())
  }

  applicationMenu(): Menu | null {
    return Menu.getApplicationMenu()
  }

  click(id: string, window: BrowserWindow | null, accelerator = false): boolean {
    const item = this.getMenuItemById(id)
    if (!item || !item.enabled) return false
    if (item.type === 'checkbox') item.checked = !item.checked
    if (item.type === 'radio') {
      for (const sibling of item.menu?.items ?? []) if (sibling.type === 'radio') sibling.checked = sibling === item
      item.checked = true
    }
    if (item.click) {
      try {
        item.click(item, window ?? undefined, { triggeredByAccelerator: accelerator, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false })
      } catch (error) {
        note(`menu item ${JSON.stringify(item.label)}: ${(error as Error).stack ?? error}`)
      }
    } else if (item.role) {
      Menu.#roles?.run(item.role.toLowerCase(), window)
    }
    if (item.type === 'checkbox' || item.type === 'radio') for (const open of Menu.#windows?.all() ?? []) open.pushMenu()
    return true
  }

  popup(options: { window?: BrowserWindow; x?: number; y?: number; positioningItem?: number; callback?: () => void } = {}): void {
    const windows = Menu.#windows
    const window = options.window ?? windows?.focused ?? windows?.all()[0] ?? null
    if (!window) return
    this.emit('menu-will-show', {})
    void window
      .call('popup', this.nodes(), options.x ?? null, options.y ?? null)
      .then((picked) => {
        if (typeof picked === 'string') this.click(picked, window)
      })
      .catch(() => undefined)
      .finally(() => {
        this.emit('menu-will-close', {})
        options.callback?.()
      })
  }

  closePopup(window?: BrowserWindow): void {
    const target = window ?? Menu.#windows?.focused
    if (target) void target.call('unpopup').catch(() => undefined)
  }
}
