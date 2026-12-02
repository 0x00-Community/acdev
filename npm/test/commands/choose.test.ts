import { describe, expect, test } from 'bun:test'
import { Tools } from '../../src/tools.ts'

describe('acdev choose', () => {
  test('button answers the next message box by index, checked or not, or cancels it', () => {
    expect(Tools.choice(['button', '2'], false, true)).toEqual({ kind: 'button', button: 2, checked: true })
    expect(Tools.choice(['button', '0'], false)).toEqual({ kind: 'button', button: 0, checked: false })
    expect(Tools.choice(['button'], true)).toEqual({ kind: 'button', button: null, checked: false })
    expect(() => Tools.choice(['button'], false)).toThrow(/button's index/)
    expect(() => Tools.choice(['button', '-1'], false)).toThrow(/button's index/)
    expect(() => Tools.choice(['button', '1', '2'], false)).toThrow(/button's index/)
    expect(() => Tools.choice(['button', '1'], true)).toThrow(/--cancel takes no index/)
    expect(() => Tools.choice(['open', 'a.md'], false, true)).toThrow(/--checked goes with button/)
  })

  test('the pickers keep their answers', () => {
    expect(Tools.choice(['open', 'a.md', 'b.md'], false)).toEqual({ kind: 'open', paths: ['a.md', 'b.md'] })
    expect(Tools.choice(['folder'], true)).toEqual({ kind: 'folder', paths: null })
    expect(() => Tools.choice(['nothing'], false)).toThrow(/folder, open, save or button/)
  })
})
