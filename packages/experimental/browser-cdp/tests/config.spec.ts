import { describe, expect, it } from 'vitest'
import { Config } from '../src/config.ts'

describe('site lists', () => {
  it('stores each entry in the form the policy compares', () => {
    const config = Config({
      allowedOrigins: ['https://Example.com/', 'http://localhost:3000'],
      blockedOrigins: ['HTTPS://a.test/', '*.Bad.example.', 'Bad.test:80', 'localhost', '[::1]:3000', '::1'],
    })
    expect(config.allowedOrigins.get()).toEqual(['https://example.com', 'http://localhost:3000'])
    expect(config.blockedOrigins.get()).toEqual(['https://a.test', '*.bad.example', 'bad.test:80', 'localhost', '[::1]:3000', '::1'])
  })

  it.each(['example.com', 'https://example.com/path', 'https://*.example.com', 'ftp://example.com', 'https://user@example.com', ''])(
    'refuses the allowed site %j', (entry) => { expect(() => Config({ allowedOrigins: [entry] })).toThrow(/allowedOrigins/u) },
  )

  it.each(['https://*.scheme.example', 'https://a.test/path', '*.*.test', 'a*.test', '*.a.test:80', 'a.test/path', 'ftp://a.test', '*', ''])(
    'refuses the blocked site %j', (entry) => { expect(() => Config({ blockedOrigins: [entry] })).toThrow(/blockedOrigins/u) },
  )

  it('preserves scheme and port in harnessHosts', () => {
    const config = Config({
      harnessHosts: ['192.168.1.9:8080', 'http://127.0.0.1:3080/dsh', 'localhost:3080', '127.0.0.1:80', 'dsh.example.com'],
    })
    expect(config.harnessHosts).toEqual(['192.168.1.9:8080', 'http://127.0.0.1:3080', 'localhost:3080', '127.0.0.1:80', 'dsh.example.com'])
  })

  it('trims executablePath and strictly validates cdpEndpoint', () => {
    expect(Config({ executablePath: '  /usr/bin/chromium  ' }).executablePath.get()).toBe('/usr/bin/chromium')
    expect(Config({ cdpEndpoint: '  http://127.0.0.1:9222  ' }).cdpEndpoint.get()).toBe('http://127.0.0.1:9222')
    for (const bad of ['http://127.0.0.1:99999', 'http://127.999.0.1:9222', 'ws://127.0.0.1:9222', 'ws://127.0.0.1:9222/']) {
      expect(() => Config({ cdpEndpoint: bad }), bad).toThrow(/cdpEndpoint/u)
    }
  })
})
