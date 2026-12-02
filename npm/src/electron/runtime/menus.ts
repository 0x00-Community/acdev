import type { MenuNode } from './protocol.ts'

export interface AppMenuItemWire {
  readonly id: string
  readonly label: string
  readonly shortcut?: string
  readonly registerShortcut?: boolean
  readonly checked?: boolean
  readonly disabled?: boolean
  onSelect?(event?: { readonly shortcut: boolean }): void
}

export interface AppMenuWire {
  readonly id: string
  readonly label: string
  readonly items: readonly ({ readonly type: 'separator' } | AppMenuItemWire)[]
}

const KEYS: Record<string, string> = {
  plus: 'equal', '+': 'equal', '-': 'minus', '=': 'equal', ',': 'comma', '.': 'period', '/': 'slash', '\\': 'backslash',
  ';': 'semicolon', "'": 'apostrophe', '[': 'bracketleft', ']': 'bracketright', '`': 'grave', space: 'space', tab: 'Tab',
  backspace: 'BackSpace', delete: 'Delete', insert: 'Insert', return: 'Return', enter: 'Return', escape: 'Escape', esc: 'Escape',
  up: 'Up', down: 'Down', left: 'Left', right: 'Right', home: 'Home', end: 'End', pageup: 'Page_Up', pagedown: 'Page_Down',
}

export function shortcutOf(accelerator: string | null): string | undefined {
  if (!accelerator) return undefined
  const plusKey = accelerator === '+' || accelerator.endsWith('++')
  const parts = plusKey ? accelerator.slice(0, -2).split('+').filter(Boolean) : accelerator.split('+')
  const last = plusKey ? '+' : parts.pop() ?? ''
  const modifiers: string[] = []
  for (const raw of parts) {
    const part = raw.toLowerCase()
    if (part === 'commandorcontrol' || part === 'cmdorctrl') modifiers.push('mod')
    else if (part === 'command' || part === 'cmd' || part === 'super' || part === 'meta') modifiers.push('super')
    else if (part === 'control' || part === 'ctrl') modifiers.push('ctrl')
    else if (part === 'alt' || part === 'option' || part === 'altgr') modifiers.push('alt')
    else if (part === 'shift') modifiers.push('shift')
  }
  const lower = last.toLowerCase()
  const key = KEYS[lower] ?? (/^f\d{1,2}$/.test(lower) ? lower.toUpperCase() : last.length === 1 ? last.toLowerCase() : last)
  return [...modifiers, key].join('+')
}

export function cleanLabel(label: string): string {
  return label.replace(/&&/g, '\u0000').replace(/&/g, '').replace(/\u0000/g, '&')
}

function flatten(nodes: readonly MenuNode[], prefix: string, pick: (id: string, accelerator: boolean) => void): AppMenuWire['items'] {
  const out: (AppMenuWire['items'][number])[] = []
  for (const node of nodes) {
    if (!node.visible) continue
    if (node.type === 'separator') {
      if (out.length > 0 && !('type' in out[out.length - 1]!)) out.push({ type: 'separator' })
      continue
    }
    const label = `${prefix}${cleanLabel(node.label)}`
    if (node.submenu) {
      if (out.length > 0 && !('type' in out[out.length - 1]!)) out.push({ type: 'separator' })
      out.push(...flatten(node.submenu, `${label} › `, pick))
      if (out.length > 0 && !('type' in out[out.length - 1]!)) out.push({ type: 'separator' })
      continue
    }
    const shortcut = shortcutOf(node.accelerator)
    out.push({
      id: node.id,
      label,
      ...(shortcut && { shortcut }),
      ...(shortcut && !node.registerAccelerator && { registerShortcut: false }),
      ...((node.type === 'checkbox' || node.type === 'radio') && { checked: node.checked }),
      ...(!node.enabled && { disabled: true }),
      onSelect: (event) => pick(node.id, event?.shortcut === true),
    })
  }
  while (out.length > 0 && 'type' in out[out.length - 1]!) out.pop()
  return out
}

export function appMenus(nodes: readonly MenuNode[], appName: string, pick: (id: string, accelerator: boolean) => void): AppMenuWire[] {
  const menus: AppMenuWire[] = []
  const loose: MenuNode[] = []
  for (const node of nodes) {
    if (!node.visible || node.type === 'separator') continue
    if (!node.submenu) {
      loose.push(node)
      continue
    }
    const label = cleanLabel(node.label) || (node.role?.toLowerCase() === 'appmenu' ? appName : node.id)
    menus.push({ id: node.id, label, items: flatten(node.submenu, '', pick) })
  }
  if (loose.length > 0) menus.unshift({ id: 'acde-electron-loose', label: appName, items: flatten(loose, '', pick) })
  return menus
}
