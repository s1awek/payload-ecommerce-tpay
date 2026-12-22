import { AdapterError } from '@wellmade-online/payload-ecommerce-core'

const isPrivateIPv4 = (host: string): boolean => {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)

  if (!match) {
    return false
  }

  const [a, b] = [Number(match[1]), Number(match[2])]

  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  )
}

const isPrivateIPv6 = (host: string): boolean => {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase()

  if (!h.includes(':')) {
    return false
  }

  if (h === '::' || h === '::1') {
    return true
  }

  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(h)

  if (mapped?.[1]) {
    return isPrivateIPv4(mapped[1])
  }

  // fc00::/7 (unique local) and fe80::/10 (link local)
  return /^f[cd][0-9a-f]{0,2}:/.test(h) || /^fe[89ab][0-9a-f]?:/.test(h)
}

/**
 * Whether Mollie could never reach this address: `localhost`, a `.local` or
 * `.localhost` name, or a private, loopback or link-local IP literal. Mollie
 * refuses a `localhost` webhook URL outright; a private address it accepts and
 * then never reaches, which is worse, because payments start and their results
 * never arrive. A public name that resolves to a private address is not caught
 * here (no DNS lookup is made).
 */
export const isUnreachableFromInternet = (value: string): boolean => {
  let url: URL

  try {
    url = new URL(value)
  } catch {
    return true
  }

  const host = url.hostname.toLowerCase()

  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    isPrivateIPv4(host) ||
    isPrivateIPv6(host)
  )
}

/**
 * Refuses a webhook address that is not an absolute http(s) URL, or one Mollie
 * cannot reach. `fix` tells the shop owner what to change ("set `webhookUrl` ...").
 */
export const assertPublicHttpUrl = (value: string | undefined, fix: string): string => {
  if (!value) {
    throw new AdapterError(`Mollie needs a webhook URL: ${fix}.`, 500)
  }

  let url: URL

  try {
    url = new URL(value)
  } catch {
    throw new AdapterError(`The Mollie webhook URL is not an absolute URL: ${fix}.`, 500)
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new AdapterError(`The Mollie webhook URL must be an http or https URL: ${fix}.`, 500)
  }

  if (isUnreachableFromInternet(value)) {
    throw new AdapterError(
      `The Mollie webhook URL points at ${url.hostname}, which Mollie cannot reach from the internet: ${fix}, to the shop's public address or to a tunnel while developing.`,
      500,
    )
  }

  return url.toString()
}

/** `redirectUrl` with `transactionID=<id>` added, keeping any query it already has. */
export const withTransactionID = (value: string, transactionID: number | string): string => {
  const url = new URL(value)
  url.searchParams.set('transactionID', String(transactionID))

  return url.toString()
}
