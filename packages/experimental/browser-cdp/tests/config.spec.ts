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
})
