import { describe, expect, test } from 'bun:test'
import { WindowChrome } from '../../src/electron/runtime/main/chrome.ts'

const mac = (options: Record<string, unknown>, release = '24.0.0') => new WindowChrome(options, 'darwin', release)
const windows = (options: Record<string, unknown>) => new WindowChrome(options, 'win32', '10.0.26100')

describe('BrowserWindow frame options as acde:window frames', () => {
  test('a plain window keeps the title bar; frame: false or a hidden title bar style drops it', () => {
    expect(mac({}).choice()).toEqual({ frame: true })
    expect(windows({ titleBarOverlay: true }).choice()).toEqual({ frame: true })
    expect(mac({ frame: false }).choice()).toEqual({ frame: false })
    expect(windows({ frame: false }).choice()).toEqual({ frame: false })
    expect(windows({ titleBarStyle: 'hidden' }).choice()).toEqual({ frame: false })
    expect(mac({ titleBarStyle: 'sideways' }).hasFrame).toBe(true)
  })

  test('on macOS a hidden title bar keeps the traffic lights over the page; titleBarOverlay adds the titlebar area', () => {
    expect(mac({ titleBarStyle: 'hidden' }).choice()).toEqual({ frame: 'overlay', controls: { titlebarArea: false } })
    expect(mac({ titleBarStyle: 'hidden', frame: false }).choice()).toEqual({ frame: 'overlay', controls: { titlebarArea: false } })
    expect(mac({ titleBarStyle: 'hidden', titleBarOverlay: { height: 35 } }).choice()).toEqual({
      frame: 'overlay',
      controls: { titlebarArea: true, height: 35 },
    })
    expect(mac({ titleBarStyle: 'customButtonsOnHover', frame: false }).choice().controls?.visible).toBe('hover')
  })

  test('traffic light positions are Electron margins, sent as the centre of the first button', () => {
    expect(mac({ titleBarStyle: 'hiddenInset' }).choice().controls?.position).toEqual({ x: 19, y: 18 })
    const window = mac({ titleBarStyle: 'hidden', trafficLightPosition: { x: 10, y: 9 } })
    expect(window.choice().controls?.position).toEqual({ x: 17, y: 16 })
    expect(mac({ titleBarStyle: 'hidden', trafficLightPosition: { x: 10, y: 9 } }, '25.5.0').choice().controls?.position).toEqual({ x: 18, y: 17 })
    window.setPosition(null)
    expect(window.position).toBeNull()
    expect(window.choice().controls?.position).toBeUndefined()
    window.setButtonsVisible(false)
    expect(window.choice().controls?.visible).toBe(false)
    const hover = mac({ titleBarStyle: 'customButtonsOnHover', frame: false })
    hover.setButtonsVisible(false)
    expect(hover.choice().controls?.visible).toBe('hover')
  })

  test('on Windows and Linux titleBarOverlay draws the controls with its colours and height; setTitleBarOverlay updates them', () => {
    const window = windows({ titleBarStyle: 'hidden', frame: false, titleBarOverlay: { height: 29, color: '#1f1f1f', symbolColor: '#ffffff' } })
    expect(window.choice()).toEqual({ frame: 'overlay', controls: { height: 29, color: '#1f1f1f', symbolColor: '#ffffff' } })
    window.setOverlay({ height: 34, color: '#ff0000' })
    expect(window.choice()).toEqual({ frame: 'overlay', controls: { height: 34, color: '#ff0000', symbolColor: '#ffffff' } })
    expect(new WindowChrome({ titleBarStyle: 'hidden', titleBarOverlay: true }, 'linux', '6.8.0').choice()).toEqual({ frame: 'overlay', controls: {} })
  })
})
