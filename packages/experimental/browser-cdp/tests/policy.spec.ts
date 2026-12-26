import { describe, expect, it } from 'vitest'
import { isLoopbackHost, parseSiteUrl, SitePolicy, type SitePolicySettings } from '../src/policy.ts'

const OWN_PORT = 4100
const LAN = '192.168.1.20'

function policy(settings: Partial<SitePolicySettings> = {}, hosts: string[] = []): SitePolicy {
  return new SitePolicy(
    () => ({ localOnly: false, allowLoopbackWithoutPrompt: true, allowedOrigins: [], blockedOrigins: [], ...settings }),
    () => ({ port: OWN_PORT, hosts }),
    () => ['127.0.0.1', '::1', LAN, 'fe80::1'],
  )
}

const navigate = (subject: SitePolicy, url: string, fromPublicPage = false) =>
  subject.admitNavigation(parseSiteUrl(url), fromPublicPage)?.code

describe('parseSiteUrl', () => {
  it.each(['', 'example.com', 'file:///etc/passwd', 'javascript:alert(1)', 'chrome://settings', `http://a/${'x'.repeat(20_000)}`])(
    'rejects %.40s', (input) => { expect(() => parseSiteUrl(input)).toThrow(expect.objectContaining({ code: 'NOT_A_URL' })) },
  )

  it('rejects credentials', () => {
    expect(() => parseSiteUrl('https://user:pw@example.com/')).toThrow(expect.objectContaining({ code: 'CREDENTIALS_FORBIDDEN' }))
  })
})

describe('isLoopbackHost', () => {
  it.each(['localhost', 'LOCALHOST.', 'app.localhost', '127.9.9.9', '0.0.0.0', '::1', '::', '::ffff:127.0.0.1', '::ffff:7f00:1'])(
    'accepts %s', (host) => { expect(isLoopbackHost(host)).toBe(true) },
  )

  it.each(['example.com', 'localhost.example.com', 'notlocalhost', LAN, '::2'])('rejects %s', (host) => {
    expect(isLoopbackHost(host)).toBe(false)
  })
})

describe('SitePolicy navigation', () => {
  it('opens a local site without asking, but not one a public page leads to', () => {
    expect(navigate(policy(), 'http://localhost:3000/')).toBeUndefined()
    expect(navigate(policy(), 'http://localhost:3000/', true)).toBe('NEEDS_REQUEST_ACCESS')
    expect(navigate(policy({ allowLoopbackWithoutPrompt: false }), 'http://localhost:3000/')).toBe('NEEDS_REQUEST_ACCESS')
  })

  it('asks for each public or private-network origin until it is granted', () => {
    const subject = policy()
    expect(navigate(subject, 'https://example.com/a')).toBe('NEEDS_REQUEST_ACCESS')
    subject.grantSession('https://example.com', false)
    expect(navigate(subject, 'https://example.com/a')).toBeUndefined()
    expect(navigate(subject, 'http://example.com/a')).toBe('NEEDS_REQUEST_ACCESS')
    expect(navigate(subject, 'https://www.example.com/')).toBe('NEEDS_REQUEST_ACCESS')
    expect(navigate(subject, 'http://192.168.1.1/')).toBe('NEEDS_REQUEST_ACCESS')
    expect(navigate(policy({ allowedOrigins: ['https://example.com'] }), 'https://example.com/')).toBeUndefined()
  })

  it.each([
    `http://localhost:${OWN_PORT}/`, `http://127.0.0.2:${OWN_PORT}/`, `http://[::1]:${OWN_PORT}/`, `http://[::ffff:127.0.0.1]:${OWN_PORT}/`,
    `http://2130706433:${OWN_PORT}/`, `http://${LAN}:${OWN_PORT}/`, 'https://dsh.example.com/',
  ])('never opens the harness at %s', (url) => {
    const subject = policy({ allowedOrigins: [new URL(url).origin] }, ['dsh.example.com'])
    subject.grantSession(new URL(url).origin, true)
    expect(navigate(subject, url)).toBe('DSH_ORIGIN_BLOCKED')
    expect(subject.refuseSite(new URL(url))?.code).toBe('DSH_ORIGIN_BLOCKED')
  })

  it('lets the block list win over every grant', () => {
    const subject = policy({
      allowedOrigins: ['https://a.example.com', 'https://b.test'], blockedOrigins: ['*.example.com', 'b.test', 'https://c.test'],
    })
    expect(navigate(subject, 'https://a.example.com/')).toBe('ORIGIN_BLOCKED')
    expect(navigate(subject, 'https://b.test/')).toBe('ORIGIN_BLOCKED')
    expect(navigate(subject, 'https://c.test/')).toBe('ORIGIN_BLOCKED')
    expect(navigate(subject, 'http://c.test/')).toBe('NEEDS_REQUEST_ACCESS')
  })

  it('stays on this computer under localOnly', () => {
    const subject = policy({ localOnly: true, allowedOrigins: ['https://example.com'] })
    expect(navigate(subject, 'https://example.com/')).toBe('LOCAL_ONLY_BLOCKED')
    expect(navigate(subject, 'http://192.168.1.1/')).toBe('LOCAL_ONLY_BLOCKED')
    expect(navigate(subject, 'http://localhost:3000/')).toBeUndefined()
  })
})

describe('SitePolicy addresses', () => {
  const PUBLIC = ['93.184.215.14']
  const check = (subject: SitePolicy, host: string, port: number, addresses: string[]) => subject.checkAddress(host, port, addresses)?.code

  it('opens public addresses with the first allowed public site', () => {
    const subject = policy()
    expect(check(subject, 'cdn.test', 443, PUBLIC)).toBe('NEEDS_REQUEST_ACCESS')
    navigate(subject, 'http://localhost:3000/')
    expect(check(subject, 'cdn.test', 443, PUBLIC)).toBe('NEEDS_REQUEST_ACCESS')
    subject.grantSession('https://example.com', false)
    navigate(subject, 'https://example.com/')
    expect(check(subject, 'cdn.test', 443, PUBLIC)).toBeUndefined()
  })

  it('permits lookups only for names that could be admitted', () => {
    const name = (subject: SitePolicy, host: string, port = 443) => subject.checkName(host, port)?.code
    const subject = policy({ blockedOrigins: ['ads.test'] })
    expect(name(subject, 'cdn.test')).toBe('NEEDS_REQUEST_ACCESS')
    expect(name(subject, 'localhost', 3000)).toBeUndefined()
    expect(name(subject, '[::1]', 3000)).toBeUndefined()
    // Approved as a local site: this name and port only.
    subject.grantSession('http://nas.test:8080', true)
    expect(name(subject, 'nas.test', 8080)).toBeUndefined()
    expect(name(subject, 'nas.test', 8081)).toBe('NEEDS_REQUEST_ACCESS')
    subject.grantSession('https://example.com', false)
    navigate(subject, 'https://example.com/')
    expect(name(subject, 'cdn.test')).toBeUndefined()
    expect(name(subject, 'ads.test')).toBe('ORIGIN_BLOCKED')
    expect(name(policy({ localOnly: true }), 'cdn.test')).toBe('LOCAL_ONLY_BLOCKED')
  })

  it('keeps public addresses closed under localOnly', () => {
    expect(check(policy({ localOnly: true }), 'cdn.test', 443, PUBLIC)).toBe('LOCAL_ONLY_BLOCKED')
  })

  it('covers one local port, under each of its loopback names', () => {
    const subject = policy()
    navigate(subject, 'http://localhost:3000/')
    expect(check(subject, '127.0.0.1', 3000, ['127.0.0.1'])).toBeUndefined()
    expect(check(subject, '[::1]', 3000, ['::1'])).toBeUndefined()
    expect(check(subject, 'localhost', 3001, ['127.0.0.1', '::1'])).toBe('NEEDS_REQUEST_ACCESS')
    expect(check(subject, '192.168.1.1', 3000, ['192.168.1.1'])).toBe('NEEDS_REQUEST_ACCESS')
  })

  it('refuses an allowed public name that now leads to a local address', () => {
    const subject = policy({ allowedOrigins: ['http://rebind.test:3000'] })
    subject.grantSession('http://rebind.test:3000', false)
    expect(navigate(subject, 'http://rebind.test:3000/')).toBeUndefined()
    expect(check(subject, 'rebind.test', 3000, ['127.0.0.1'])).toBe('NEEDS_REQUEST_ACCESS')
    expect(check(subject, 'rebind.test', 3000, [...PUBLIC, '10.0.0.1'])).toBe('NEEDS_REQUEST_ACCESS')
    subject.grantSession('http://rebind.test:3000', true)
    expect(check(subject, 'rebind.test', 3000, ['10.0.0.1'])).toBeUndefined()
  })

  it('accepts an always-allowed local address without a navigation', () => {
    expect(check(policy({ allowedOrigins: ['http://192.168.1.1'] }), '192.168.1.1', 80, ['192.168.1.1'])).toBeUndefined()
  })

  it.each([['name.test', '127.0.0.1'], ['name.test', '::ffff:127.0.0.1'], ['name.test', LAN], [LAN, LAN], ['localhost', '::1']])(
    'never connects %s at %s to the harness', (host, address) => {
      const subject = policy()
      subject.grantSession(`http://${host}:${OWN_PORT}`, true)
      expect(check(subject, host, OWN_PORT, [address])).toBe('DSH_ORIGIN_BLOCKED')
    },
  )

  it('applies the block list to page requests', () => {
    const subject = policy({ blockedOrigins: ['https://ads.test'] })
    expect(check(subject, 'ads.test', 443, PUBLIC)).toBe('ORIGIN_BLOCKED')
  })

  it('blocks a site on this computer under all its names, and no other port', () => {
    const subject = policy({ blockedOrigins: ['http://localhost:3000'] })
    expect(navigate(subject, 'http://127.0.0.1:3000/')).toBe('ORIGIN_BLOCKED')
    expect(check(subject, '127.0.0.1', 3000, ['127.0.0.1'])).toBe('ORIGIN_BLOCKED')
    expect(navigate(subject, 'http://localhost:5173/')).toBeUndefined()
    expect(check(subject, 'localhost', 5173, ['127.0.0.1'])).toBeUndefined()
  })

  it.each([
    ['localhost:3000', 3000, true], ['localhost:3000', 5173, false], ['[::1]:80', 80, true], ['[::1]:80', 81, false],
    ['localhost', 5173, true], ['127.0.0.1', 5173, true], ['192.168.1.4', 5173, false],
  ])('reads the blocked name %s for port %i of this computer', (entry, port, blocked) => {
    const subject = policy({ blockedOrigins: [entry] })
    expect(navigate(subject, `http://127.0.0.1:${port}/`)).toBe(blocked ? 'ORIGIN_BLOCKED' : undefined)
    expect(check(subject, 'localhost', port, ['127.0.0.1'])).toBe(blocked ? 'ORIGIN_BLOCKED' : undefined)
  })

  it('matches configured names written with a port or in capitals', () => {
    const subject = policy({ localOnly: false, blockedOrigins: ['Bad.test:8443'] }, ['Proxy.test:8443', '[2001:db8::1]:80'])
    for (const [url, code] of [
      ['https://proxy.test/', 'DSH_ORIGIN_BLOCKED'], ['http://[2001:db8::1]:9000/', 'DSH_ORIGIN_BLOCKED'], ['https://bad.test/', 'ORIGIN_BLOCKED'],
    ] as const) expect(subject.refuseSite(new URL(url))?.code, url).toBe(code)
  })
})
