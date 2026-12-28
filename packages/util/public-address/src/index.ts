/**
 * Classify an IP address as public or not, so a caller can keep untrusted input from reaching this host or its network.
 * A caller that resolves a name must connect to the address it classified: a second lookup can answer differently.
 * @module @deepseek-ai/dsh-public-address
 */

import { BlockList, isIP } from 'node:net'

/**
 * Address ranges that are not on the public internet: loopback, private, link-local, carrier-grade NAT, multicast, and
 * the deprecated IPv6 site-local range. An IPv6 address that carries an IPv4 one is judged by that IPv4 address too
 * ({@link embeddedIPv4}).
 */
const NON_PUBLIC = new BlockList()

for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) {
  NON_PUBLIC.addSubnet(network, prefix, 'ipv4')
}

for (const [network, prefix] of [
  ['::', 128], ['::1', 128], ['64:ff9b:1::', 48], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
] as const) {
  NON_PUBLIC.addSubnet(network, prefix, 'ipv6')
}

/**
 * Whether an address is on the public internet.
 * @param address - an IPv4 or IPv6 address. Local-use ranges (including RFC 8215 NAT64 `64:ff9b:1::/48`) are refused
 *   directly; an IPv4-mapped address is judged by its IPv4 part, and so are the IPv6 forms that route to an embedded
 *   IPv4 address (NAT64 `64:ff9b::/96`, Teredo `2001::/32`, 6to4 `2002::/16`, IPv4-compatible `::/96`).
 * @returns false for a non-public address, and for a value that is not an address at all.
 */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 0) return false
  if (family === 4) return !NON_PUBLIC.check(address, 'ipv4')
  if (NON_PUBLIC.check(address, 'ipv6')) return false
  const embedded = embeddedIPv4(address)
  return embedded === undefined || !NON_PUBLIC.check(embedded, 'ipv4')
}

/**
 * The IPv4 address an IPv6 one routes to, for the forms that carry one at fixed bit positions: well-known NAT64
 * `64:ff9b::/96`, Teredo `2001::/32` (whose client IPv4 in bits 96-127 is bitwise-inverted), IPv4-compatible `::/96`
 * (`::127.0.0.1`), and 6to4 `2002::/16` (bits 16-47).
 * @param address - a valid IPv6 address.
 * @returns the embedded IPv4 address in dotted form, or undefined for an address that carries none.
 */
function embeddedIPv4(address: string): string | undefined {
  const groups = ipv6Groups(address)
  const [first = 0, second = 0, third = 0] = groups
  const [high = 0, low = 0] = groups.slice(6)
  const dotted = (a: number, b: number) => `${a >> 8}.${a & 0xff}.${b >> 8}.${b & 0xff}`
  if (first === 0x2002) return dotted(second, third)
  if (first === 0x2001 && second === 0) return dotted(high ^ 0xffff, low ^ 0xffff)
  const middle = groups.slice(2, 6).every(group => group === 0)
  if (first === 0x64 && second === 0xff9b && middle) return dotted(high, low)
  if (first === 0 && second === 0 && middle) return dotted(high, low)
  return undefined
}

/**
 * The eight 16-bit groups of a valid IPv6 address, with `::` expanded and a trailing dotted IPv4 part folded in.
 * @param address - a valid IPv6 address (as {@link isIP} reports).
 * @returns the groups, most significant first.
 */
function ipv6Groups(address: string): number[] {
  let text = address
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text)
  if (dotted) {
    const [a, b, c, d] = dotted.slice(1).map(Number) as [number, number, number, number]
    text = `${text.slice(0, dotted.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const [head, tail] = text.split('::') as [string, string | undefined]
  const parse = (part: string) => part === '' ? [] : part.split(':').map(group => Number.parseInt(group, 16))
  const front = parse(head)
  if (tail === undefined) return front
  const back = parse(tail)
  return [...front, ...Array<number>(8 - front.length - back.length).fill(0), ...back]
}
