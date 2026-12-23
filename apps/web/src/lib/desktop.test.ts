import { afterEach, describe, expect, it } from 'vitest'
import { OfflineMutationError } from './api'
import { isDesktopApp } from './desktop'

const browserAgent = navigator.userAgent

function userAgent(value: string) {
  Object.defineProperty(navigator, 'userAgent', { value, configurable: true })
}

afterEach(() => userAgent(browserAgent))

describe('isDesktopApp', () => {
  it('follows the user agent on every call', () => {
    expect(isDesktopApp()).toBe(false)
    userAgent('Mozilla/5.0 Chrome/140.0 Electron/38.0.0 Safari/537.36')
    expect(isDesktopApp()).toBe(true)
    userAgent('Mozilla/5.0 Chrome/140.0 Safari/537.36')
    expect(isDesktopApp()).toBe(false)
  })

  it('words the offline refusal for the app, and leaves the web one as it was', () => {
    expect(new OfflineMutationError().message).toBe(
      'Esta ação só funciona quando o Finora está respondendo e não pode ser adicionada à fila offline.',
    )
    userAgent('Finora Electron/38.0.0')
    expect(new OfflineMutationError().message).toBe('O Finora não respondeu: nada foi salvo.')
  })
})
