import { describe, expect, it } from 'vitest'
import { cssRules, declaredValue } from '../../components/cascadeForTests'

describe('the layout of the writing line', () => {
  // The list's content sizes the label's column: with no ceiling, a long account
  // name leaves the category too narrow to press. jsdom lays nothing out, so the
  // rule is read.
  it.each([[[]], [['(max-width: 899.98px)']]])('stops the account list from growing with its name (%j)', (media) => {
    const host = document.createElement('div')
    host.innerHTML = '<div class="home"><form class="home-write"><select class="select home-write-account"></select></form></div>'
    const account = host.querySelector('select')!
    expect(declaredValue(account, 'max-width', cssRules('features/home/home.css', media))).toBe('16rem')
  })
})
