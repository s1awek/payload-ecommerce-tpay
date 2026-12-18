/**
 * A refusal the adapter has already decided on, with the HTTP status it should
 * travel with. Endpoints pass these through as they are; any other error is
 * flattened to a plain message so that provider paths and status codes stay in
 * the log rather than travelling to the browser.
 */
export class AdapterError extends Error {
  public readonly status: number

  constructor(message: string, status = 400) {
    super(message)
    this.name = 'AdapterError'
    this.status = status
  }
}

/**
 * The provider reports a payment whose amount or currency is not the one on the
 * transaction document being closed.
 */
export class RemoteMismatchError extends Error {
  public readonly status = 409

  constructor(message: string) {
    super(message)
    this.name = 'RemoteMismatchError'
  }
}

/**
 * The one answer given both for a transaction that does not exist and for a
 * transaction that belongs to somebody else. Transaction identifiers are often
 * consecutive integers, so two different messages would turn an endpoint into an
 * oracle telling a stranger which identifiers exist - and the answer a caller is
 * entitled to is the same in both cases: not yours.
 */
export const NOT_YOURS_MESSAGE = 'You are not allowed to access this payment.'

export const notYours = (): AdapterError => new AdapterError(NOT_YOURS_MESSAGE, 403)
