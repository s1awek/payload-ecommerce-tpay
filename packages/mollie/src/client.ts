/**
 * Mollie Payments API client: plain `fetch` against the documented REST
 * endpoints, no SDK.
 *
 * Why no SDK: `@mollie/api-client` is in maintenance mode (its repository says
 * so and asks users to migrate by 10 February 2027), and the generated
 * `mollie-api-typescript` brings a dependency tree and a Node floor of its own.
 * This adapter needs two calls, create and get a payment, and both are a few
 * lines of `fetch`.
 *
 * Authentication: an organisation API key in the `Authorization: Bearer`
 * header. The key's prefix decides the mode: `test_` keys create and read test
 * payments only, `live_` keys live ones.
 */

export const MOLLIE_API_URL = 'https://api.mollie.com/v2'

export type MollieMode = 'live' | 'test'

export type MollieAmount = {
  currency: string
  value: string
}

export type MolliePaymentRequest = {
  amount: MollieAmount
  cancelUrl?: string
  description: string
  locale?: string
  metadata?: Record<string, unknown>
  method?: string | string[]
  redirectUrl: string
  webhookUrl: string
}

export type MolliePayment = {
  [key: string]: unknown
  _links?: {
    [key: string]: { href?: string; type?: string } | undefined
    checkout?: { href?: string; type?: string }
  }
  amount?: MollieAmount
  amountChargedBack?: MollieAmount
  amountRefunded?: MollieAmount
  id?: string
  metadata?: unknown
  mode?: string
  status?: string
}

export type MollieClientOptions = {
  apiKey: string
  /** Overrides the API URL. Meant for tests against a local fake of the API. */
  baseUrl?: string
  /** Injectable fetch, used in tests instead of the network. */
  fetchImpl?: typeof fetch
  /**
   * Ceiling on a single request to Mollie, in milliseconds. Defaults to 15000;
   * `0` turns it off.
   */
  timeoutMs?: number
}

/**
 * The mode a key belongs to, read from its prefix. `undefined` for anything that
 * is not an API key (an organisation access token, a typo).
 */
export const modeOfApiKey = (apiKey: unknown): MollieMode | undefined => {
  if (typeof apiKey !== 'string') {
    return undefined
  }

  if (/^test_[A-Za-z0-9]{10,}$/.test(apiKey)) {
    return 'test'
  }

  if (/^live_[A-Za-z0-9]{10,}$/.test(apiKey)) {
    return 'live'
  }

  return undefined
}

/**
 * An error answer from the Mollie API. The message carries the HTTP status and
 * Mollie's own `detail` text (for example "The amount is lower than the
 * minimum"), never the request URL and never the API key.
 */
export class MollieApiError extends Error {
  public readonly body: unknown
  public readonly status: number

  constructor(message: string, status: number, body: unknown) {
    super(message)
    this.name = 'MollieApiError'
    this.status = status
    this.body = body
  }
}

const detailOf = (body: unknown): string | undefined => {
  if (body && typeof body === 'object') {
    const detail = (body as Record<string, unknown>).detail
    const field = (body as Record<string, unknown>).field

    if (typeof detail === 'string' && detail.length > 0) {
      return typeof field === 'string' && field.length > 0 ? `${detail} (field: ${field})` : detail
    }
  }

  return undefined
}

export class MollieClient {
  public readonly mode: MollieMode

  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number

  constructor(options: MollieClientOptions) {
    const { apiKey, baseUrl, fetchImpl, timeoutMs } = options
    const mode = modeOfApiKey(apiKey)

    if (!mode) {
      throw new Error(
        'The Mollie API key must be a test_ or live_ API key from the Mollie dashboard (Developers > API keys).',
      )
    }

    this.apiKey = apiKey
    this.mode = mode
    this.baseUrl = (baseUrl || MOLLIE_API_URL).replace(/\/+$/, '')
    this.fetchImpl = fetchImpl || globalThis.fetch
    this.timeoutMs = Number.isFinite(Number(timeoutMs)) ? Number(timeoutMs) : 15_000
  }

  /**
   * Creates a payment. `idempotencyKey` makes a repeated request (a retry after
   * a timeout, a double submit) return the first payment instead of creating a
   * second one; Mollie keeps keys for one hour.
   */
  public async createPayment(
    body: MolliePaymentRequest,
    options: { idempotencyKey?: string; timeoutMs?: number } = {},
  ): Promise<MolliePayment> {
    return await this.request<MolliePayment>('POST', '/payments', body, options)
  }

  public async getPayment(paymentId: string, options: { timeoutMs?: number } = {}): Promise<MolliePayment> {
    if (!paymentId) {
      throw new Error('A Mollie payment ID is required.')
    }

    return await this.request<MolliePayment>(
      'GET',
      `/payments/${encodeURIComponent(paymentId)}`,
      undefined,
      options,
    )
  }

  private abortSignal(timeoutMs: number | undefined): AbortSignal | undefined {
    const ceiling = timeoutMs === undefined ? this.timeoutMs : timeoutMs

    return ceiling > 0 ? AbortSignal.timeout(ceiling) : undefined
  }

  private async readBody(response: Response): Promise<unknown> {
    const text = await response.text()

    if (!text) {
      return undefined
    }

    try {
      return JSON.parse(text)
    } catch {
      return text
    }
  }

  private async request<T>(
    method: string,
    path: string,
    payload: unknown,
    options: { idempotencyKey?: string; timeoutMs?: number },
  ): Promise<T> {
    let response: Response

    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
          ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(options.idempotencyKey ? { 'Idempotency-Key': options.idempotencyKey } : {}),
        },
        method,
        signal: this.abortSignal(options.timeoutMs),
      })
    } catch (error) {
      // The underlying error can carry the full URL; the message here does not.
      const reason =
        error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
          ? 'timed out'
          : 'could not be sent'

      throw new MollieApiError(`Mollie request ${method} ${path.split('/')[1]} ${reason}`, 0, undefined)
    }

    const body = await this.readBody(response)

    if (!response.ok) {
      const detail = detailOf(body)

      throw new MollieApiError(
        `Mollie answered HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
        response.status,
        body,
      )
    }

    return body as T
  }
}
