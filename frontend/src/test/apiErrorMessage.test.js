// Error messages shown to shopkeepers: plain language, no field-name
// prefixes, no developer terms.
import { describe, expect, it } from 'vitest'
import { apiErrorMessage, apiForbiddenMessage } from '../api/client'

const fail = (status, data) => ({ response: { status, data } })

describe('apiErrorMessage', () => {
  it('drops field-name prefixes from validation errors', () => {
    const msg = apiErrorMessage(fail(400, { line_items: ['Not enough stock for Mixture 100 — only 40 pieces available.'] }))
    expect(msg).toBe('Not enough stock for Mixture 100 — only 40 pieces available.')
    expect(msg).not.toMatch(/line_items/)
  })

  it('joins several messages into readable sentences', () => {
    const msg = apiErrorMessage(fail(400, {
      quantity: ['Quantity must be greater than zero'],
      line_items: [{}, { rate_charged: ['Rate cannot be negative.'] }],
    }))
    expect(msg).toBe('Quantity must be greater than zero. Rate cannot be negative.')
    expect(msg).not.toMatch(/quantity:|line_items|\[object Object\]/)
  })

  it('names the field in DRF generic messages instead of a raw key', () => {
    expect(apiErrorMessage(fail(400, { payment_date: ['This field is required.'] }))).toBe('Payment date is required.')
    expect(apiErrorMessage(fail(400, { non_field_errors: ['This field is required.'] }))).toBe('This field is required.')
  })

  it('never shows a raw HTML error page', () => {
    const html = '<!DOCTYPE html> <html lang="en"><head><title>Page not found</title></head><body>…</body></html>'
    const notFound = apiErrorMessage(fail(404, html))
    expect(notFound).toMatch(/restart the server/)
    expect(notFound).not.toMatch(/</)
    expect(apiErrorMessage(fail(418, html))).toBe('Something went wrong. Please try again.')
  })

  it('keeps a JSON 404 detail such as "Customer not found."', () => {
    expect(apiErrorMessage(fail(404, { detail: 'Customer not found.' }))).toBe('Customer not found.')
  })

  it('keeps a string detail as-is', () => {
    expect(apiErrorMessage(fail(400, { detail: 'Invoice is already posted.' }))).toBe('Invoice is already posted.')
  })

  it('uses plain language for transport and server failures', () => {
    expect(apiErrorMessage({})).toBe("Couldn't reach the server. Check your connection and try again.")
    expect(apiErrorMessage(fail(500, {}))).toBe('Something went wrong on our side. Please try again.')
    expect(apiErrorMessage(fail(409, {}))).toBe('This looks like a duplicate submission. Please refresh and try again.')
    expect(apiErrorMessage(fail(418, {}))).toBe('Something went wrong. Please try again.')
    expect(apiErrorMessage(fail(400, new Blob(['x'])))).toBe('Something went wrong. Please try again.')
  })

  it('keeps the messages that were already plain', () => {
    expect(apiErrorMessage(fail(401, {}))).toBe('Your session has expired. Please log in again.')
    expect(apiErrorMessage(fail(403, {}))).toBe('You do not have permission to perform this action.')
    expect(apiErrorMessage(fail(409, { detail: 'Already reversed.' }))).toBe('Already reversed.')
    expect(apiForbiddenMessage(fail(403, {}), 'reverse payments')).toBe('You do not have permission to reverse payments.')
    expect(apiForbiddenMessage({}, 'reverse payments')).toBe("Couldn't reach the server. Check your connection and try again.")
  })
})
