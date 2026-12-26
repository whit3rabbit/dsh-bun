import { describe, expect, it } from 'vitest'
import { admitMediaSource, RefusedSourceError, type HostResolver } from '../src/media-source.ts'

/** Both switches off: a received message fetches what the platform hands it and nothing else. */
const REFUSING = { file: false, internal: false }

/** Both switches on: the deployment accepts what a chat member names. */
const ACCEPTING = { file: true, internal: true }

/** A resolver over a fixed host table; any other name fails like DNS would. */
function resolving(table: Record<string, readonly string[]>): HostResolver {
  return async (hostname) => {
    const addresses = table[hostname]
    if (addresses === undefined) throw new Error(`no such host: ${hostname}`)
    return addresses
  }
}

const PUBLIC_MEDIA_HOST = 'media.example'

describe('admitMediaSource', () => {
  const resolve = resolving({ [PUBLIC_MEDIA_HOST]: ['93.184.216.34'], metadata: ['169.254.169.254'] })
  const receiver = { platform: 'lark', selfId: 'ou_bot' }
  const at = { timeout: 1000, resolve, receiver }

  it('accepts inline sources, a public host, and a resource of the receiving bot', async () => {
    for (const src of [
      'satori:lark/ou_bot/messages/om_1/resources/file_1?type=image',
      'data:image/png;base64,iVBORw0KGgo=',
      'base64://iVBORw0KGgo=',
      `https://${PUBLIC_MEDIA_HOST}/a.png`,
    ]) {
      await expect(admitMediaSource(src, REFUSING, at), src).resolves.toBeUndefined()
    }
  })

  it('refuses a file: source a chat member named, naming the switch that would accept it', async () => {
    const src = 'file:///home/u/.ssh/id_rsa'
    await expect(admitMediaSource(src, REFUSING, at)).rejects.toThrow(RefusedSourceError)
    await expect(admitMediaSource(src, REFUSING, at)).rejects.toThrow('media.source.file')
    await expect(admitMediaSource(src, ACCEPTING, at)).resolves.toBeUndefined()
  })

  it('refuses a non-public address a chat member named', async () => {
    for (const src of [
      'http://127.0.0.1:8080/status',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.5/x.png',
      'http://[::1]/x.png',
      'http://[::ffff:127.0.0.1]/x.png',
    ]) {
      await expect(admitMediaSource(src, REFUSING, at), src).rejects.toThrow(RefusedSourceError)
    }
  })

  it('refuses a name that resolves to a non-public address, and accepts it once internal is on', async () => {
    const src = 'http://metadata/computeMetadata/v1/'
    await expect(admitMediaSource(src, REFUSING, at)).rejects.toThrow('non-public address')
    await expect(admitMediaSource(src, ACCEPTING, at)).resolves.toBeUndefined()
  })

  it('refuses a name when any of its addresses is non-public', async () => {
    const split = resolving({ mixed: ['93.184.216.34', '10.0.0.5'] })
    await expect(admitMediaSource('https://mixed/x.png', REFUSING, { ...at, resolve: split })).rejects.toThrow('10.0.0.5')
  })

  it('refuses localhost through the system resolver', async () => {
    // The default resolver, not a stub: a name that only ever points at this host is refused like the literal address.
    await expect(admitMediaSource('http://localhost/x.png', REFUSING, { timeout: 5000 })).rejects.toThrow('non-public address')
    await expect(admitMediaSource('http://localhost/x.png', ACCEPTING, { timeout: 5000 })).resolves.toBeUndefined()
  })

  it('refuses a name it cannot classify instead of leaving the decision to the fetch', async () => {
    // The fetch resolves the name again; a resolver that answers differently then is the case this rule cannot judge.
    await expect(admitMediaSource('https://nowhere.example/x.png', REFUSING, at)).rejects.toThrow('did not resolve')
  })

  it('refuses a host whose lookup outlives the deadline', async () => {
    const hanging: HostResolver = () => new Promise(() => {})
    await expect(admitMediaSource('https://slow.example/x.png', REFUSING, { timeout: 10, resolve: hanging })).rejects.toThrow('did not resolve')
  })

  it('aborts a hanging host lookup immediately when the caller signal fires', async () => {
    const hanging: HostResolver = () => new Promise(() => {})
    const controller = new AbortController()
    const pending = admitMediaSource('https://slow.example/x.png', REFUSING, {
      timeout: 30_000,
      resolve: hanging,
      signal: controller.signal,
    })
    controller.abort(new Error('cancelled by user'))
    await expect(pending).rejects.toThrow('cancelled by user')

    await expect(admitMediaSource('https://slow.example/x.png', REFUSING, {
      timeout: 30_000,
      resolve: hanging,
      signal: controller.signal,
    })).rejects.toThrow('cancelled by user')
  })

  it('refuses a satori: resource of another bot, and every one when the receiver is unknown', async () => {
    for (const src of [
      'satori:lark/ou_other/messages/om_1/resources/file_1?type=image',
      'satori:qq/ou_bot/messages/om_1/resources/file_1',
      'satori:lark/ou_bot_2/images/img_1',
    ]) {
      await expect(admitMediaSource(src, ACCEPTING, at), src).rejects.toThrow('not a resource of the bot that received')
    }
    const own = 'satori:lark/ou_bot/images/img_1'
    await expect(admitMediaSource(own, ACCEPTING, { timeout: 1000, resolve })).rejects.toThrow(RefusedSourceError)
  })

  it('refuses a scheme and a source it cannot parse', async () => {
    await expect(admitMediaSource('ftp://files.example/x.png', REFUSING, at)).rejects.toThrow('scheme')
    await expect(admitMediaSource('', REFUSING, at)).rejects.toThrow('is not a URL')
    await expect(admitMediaSource('not a url', REFUSING, at)).rejects.toThrow('is not a URL')
  })

  it('keeps a diagnostic short for a source that carries megabytes', async () => {
    const src = `data:image/png;base64,${'A'.repeat(4096)}`
    await expect(admitMediaSource(src, REFUSING, at)).resolves.toBeUndefined()
    await expect(admitMediaSource('file:///' + 'a'.repeat(4096), REFUSING, at))
      .rejects.toThrow(/^file:\/\/\/a+… names a path/)
  })
})
