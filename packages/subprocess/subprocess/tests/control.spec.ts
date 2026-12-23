import { afterEach, describe, expect, it, vi } from 'vitest'

const connect = vi.hoisted(() => vi.fn())
const socket = vi.hoisted(() => vi.fn(function () { return { connect } }))
vi.mock('node:net', () => ({ Socket: socket }))

import { openInheritedControlChannel, SUBPROCESS_CONTROL_ENV } from '../src/control.ts'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  socket.mockClear()
  connect.mockClear()
})

/** Report another platform and runtime to the code under test. */
function stubRuntime(platform: NodeJS.Platform, bun: string | undefined): void {
  vi.stubGlobal('process', { env: process.env, platform, versions: { bun } })
}

describe('inherited control channel', () => {
  it.each([
    ['linux', '1.5.0'], ['darwin', '1.5.0'], ['win32', undefined],
  ] as const)('consumes the provider marker and opens a duplex descriptor before allowing another open on %s with Bun %s', (platform, bun) => {
    vi.stubEnv(SUBPROCESS_CONTROL_ENV, 'pipe')
    stubRuntime(platform, bun)
    openInheritedControlChannel()
    expect(socket).toHaveBeenCalledExactlyOnceWith({ fd: 7, readable: true, writable: true, allowHalfOpen: true })
    expect(process.env[SUBPROCESS_CONTROL_ENV]).toBeUndefined()
    expect(() => openInheritedControlChannel()).toThrow('not inherited')
    expect(socket).toHaveBeenCalledOnce()
    expect(connect).not.toHaveBeenCalled()
  })

  it('adopts the descriptor through connect under Bun on Windows, where the constructor opens it for writing only', () => {
    vi.stubEnv(SUBPROCESS_CONTROL_ENV, 'pipe')
    stubRuntime('win32', '1.5.0')
    openInheritedControlChannel()
    expect(socket).toHaveBeenCalledExactlyOnceWith({ allowHalfOpen: true })
    expect(connect).toHaveBeenCalledExactlyOnceWith({ fd: 7 })
    expect(process.env[SUBPROCESS_CONTROL_ENV]).toBeUndefined()
  })

  it.each([undefined, 'invalid'])('rejects an absent or invalid launch marker: %s', (marker) => {
    vi.stubEnv(SUBPROCESS_CONTROL_ENV, marker)
    expect(() => openInheritedControlChannel()).toThrow('not inherited')
    expect(process.env[SUBPROCESS_CONTROL_ENV]).toBeUndefined()
    expect(socket).not.toHaveBeenCalled()
  })
})
