import type { MenuNode } from '../protocol.ts'
import { cleanLabel } from '../menus.ts'

const SURFACE = 'all:initial;box-sizing:border-box;font:13px/1.4 system-ui,-apple-system,sans-serif;color:CanvasText;'

function host(): HTMLElement {
  const layer = document.createElement('div')
  layer.setAttribute('data-acde-electron', '')
  layer.setAttribute('style', `${SURFACE}position:fixed;inset:0;z-index:2147483647;background:transparent;`)
  document.documentElement.append(layer)
  return layer
}

export class MenuPopup {
  #layer: HTMLElement | null = null
  #done: ((id: string | null) => void) | null = null
  #point: { x: number; y: number } = { x: 0, y: 0 }

  constructor() {
    window.addEventListener('contextmenu', (event) => (this.#point = { x: event.clientX, y: event.clientY }), true)
    window.addEventListener('pointerdown', (event) => (this.#point = { x: event.clientX, y: event.clientY }), true)
  }

  show(nodes: readonly MenuNode[], x: number | null, y: number | null): Promise<string | null> {
    this.close()
    return new Promise((resolve) => {
      this.#done = resolve
      const layer = host()
      this.#layer = layer
      layer.addEventListener('pointerdown', (event) => {
        if (event.target === layer) this.close()
      })
      layer.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') this.close()
      })
      this.#panel(layer, nodes, x ?? this.#point.x, y ?? this.#point.y)
    })
  }

  #panel(layer: HTMLElement, nodes: readonly MenuNode[], x: number, y: number): HTMLElement {
    const panel = document.createElement('div')
    panel.setAttribute('role', 'menu')
    panel.setAttribute(
      'style',
      `${SURFACE}position:fixed;left:${x}px;top:${y}px;min-width:180px;padding:4px;border-radius:8px;background:Canvas;` +
        'box-shadow:0 8px 28px rgba(0,0,0,.28),0 0 0 1px rgba(127,127,127,.25);',
    )
    for (const node of nodes) {
      if (!node.visible) continue
      if (node.type === 'separator') {
        const line = document.createElement('div')
        line.setAttribute('style', `${SURFACE}display:block;height:1px;margin:4px 6px;background:rgba(127,127,127,.3);`)
        panel.append(line)
        continue
      }
      const row = document.createElement('div')
      row.setAttribute('role', 'menuitem')
      const base = `${SURFACE}display:flex;gap:24px;justify-content:space-between;padding:4px 10px;border-radius:5px;cursor:default;`
      row.setAttribute('style', `${base}${node.enabled ? '' : 'opacity:.45;'}`)
      const label = document.createElement('span')
      label.setAttribute('style', SURFACE)
      label.textContent = `${node.checked ? '✓ ' : ''}${cleanLabel(node.label)}`
      const hint = document.createElement('span')
      hint.setAttribute('style', `${SURFACE}opacity:.55;`)
      hint.textContent = node.submenu ? '›' : (node.accelerator ?? '').replace(/CommandOrControl|CmdOrCtrl/g, 'Ctrl')
      row.append(label, hint)
      row.addEventListener('pointerenter', () => row.setAttribute('style', `${base}background:Highlight;color:HighlightText;`))
      row.addEventListener('pointerleave', () => row.setAttribute('style', `${base}${node.enabled ? '' : 'opacity:.45;'}`))
      if (node.enabled && node.submenu) {
        let open: HTMLElement | null = null
        row.addEventListener('pointerenter', () => {
          if (open) return
          const box = row.getBoundingClientRect()
          open = this.#panel(layer, node.submenu!, box.right, box.top - 4)
        })
      } else if (node.enabled) {
        row.addEventListener('click', () => this.#finish(node.id))
      }
      panel.append(row)
    }
    layer.append(panel)
    const box = panel.getBoundingClientRect()
    if (box.right > innerWidth) panel.style.left = `${Math.max(0, innerWidth - box.width - 4)}px`
    if (box.bottom > innerHeight) panel.style.top = `${Math.max(0, innerHeight - box.height - 4)}px`
    return panel
  }

  #finish(id: string | null): void {
    const done = this.#done
    this.#done = null
    this.#layer?.remove()
    this.#layer = null
    done?.(id)
  }

  close(): void {
    this.#finish(null)
  }
}

export interface MessageBox {
  readonly type: string
  readonly title: string
  readonly message: string
  readonly detail: string
  readonly buttons: readonly string[]
  readonly defaultId: number
  readonly cancelId: number
  readonly checkboxLabel: string
  readonly checkboxChecked: boolean
}

export function messageBox(options: MessageBox): Promise<{ response: number; checkboxChecked: boolean }> {
  return new Promise((resolve) => {
    const layer = host()
    layer.style.background = 'rgba(0,0,0,.28)'
    layer.style.display = 'flex'
    layer.style.alignItems = 'center'
    layer.style.justifyContent = 'center'
    const box = document.createElement('div')
    box.setAttribute('role', 'alertdialog')
    box.setAttribute(
      'style',
      `${SURFACE}display:flex;flex-direction:column;gap:10px;max-width:420px;min-width:280px;padding:20px;border-radius:12px;` +
        'background:Canvas;box-shadow:0 18px 48px rgba(0,0,0,.35);',
    )
    const text = (value: string, style: string) => {
      const node = document.createElement('div')
      node.setAttribute('style', `${SURFACE}display:block;white-space:pre-wrap;${style}`)
      node.textContent = value
      return node
    }
    if (options.message || options.title) box.append(text(options.message || options.title, 'font-weight:600;font-size:14px;'))
    if (options.detail) box.append(text(options.detail, 'opacity:.8;'))
    let checked = options.checkboxChecked
    if (options.checkboxLabel) {
      const label = document.createElement('label')
      label.setAttribute('style', `${SURFACE}display:flex;gap:6px;align-items:center;`)
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.checked = checked
      input.addEventListener('change', () => (checked = input.checked))
      label.append(input, document.createTextNode(options.checkboxLabel))
      box.append(label)
    }
    const row = document.createElement('div')
    row.setAttribute('style', `${SURFACE}display:flex;gap:8px;justify-content:flex-end;margin-top:6px;`)
    const finish = (response: number) => {
      layer.remove()
      resolve({ response, checkboxChecked: checked })
    }
    options.buttons.forEach((label, index) => {
      const button = document.createElement('button')
      const strong = index === options.defaultId
      button.setAttribute(
        'style',
        `${SURFACE}padding:5px 14px;border-radius:6px;cursor:default;` +
          (strong ? 'background:AccentColor;color:AccentColorText;' : 'background:ButtonFace;color:ButtonText;border:1px solid rgba(127,127,127,.35);'),
      )
      button.textContent = label.replace(/&/g, '')
      button.addEventListener('click', () => finish(index))
      row.append(button)
      if (strong) queueMicrotask(() => button.focus())
    })
    box.append(row)
    layer.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') finish(options.cancelId)
    })
    layer.append(box)
  })
}
