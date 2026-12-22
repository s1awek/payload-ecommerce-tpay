import type { PayloadRequest } from 'payload'

/**
 * Public address of an endpoint the adapter mounts, for a provider to call.
 *
 * Built per request because two of its parts live in the running shop, not in the
 * adapter options: the API route (`routes.api` in the Payload config, `/api` when
 * not set) and the Next.js `basePath`, which `withPayload` puts in
 * `NEXT_BASE_PATH`. A shop on `/backend`, or under a base path, that got an address
 * without them started payments whose results went to a 404 (acceptance runs
 * 21.12 and 22.12.2026). A `serverUrl` that already ends with the base path is
 * taken as it is.
 */
export const publicEndpointUrl = (args: {
  /** Path under the API route, e.g. `/payments/mollie/webhook`. */
  path: string
  req: PayloadRequest
  serverUrl: string | undefined
}): string | undefined => {
  const { path, req, serverUrl } = args

  if (!serverUrl) {
    return undefined
  }

  const trimmed = (value: string): string => value.replace(/\/+$/, '')
  const rooted = (value: string): string => (!value || value.startsWith('/') ? value : `/${value}`)

  const server = trimmed(serverUrl)
  const basePath = rooted(trimmed(process.env.NEXT_BASE_PATH ?? ''))
  const apiRoute = rooted(trimmed(String(req.payload?.config?.routes?.api ?? '/api')))

  return `${server}${basePath && !server.endsWith(basePath) ? basePath : ''}${apiRoute}${path}`
}
