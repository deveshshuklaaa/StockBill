import { describe, expect, it } from 'vitest'
import { mapFieldErrors } from '../utils/formErrors'

const axiosErr = (status, data) => ({ isAxiosError: true, response: { status, data } })

describe('mapFieldErrors', () => {
  it('maps {field: [msgs]} to the first message', () => {
    const r = mapFieldErrors(axiosErr(400, { name: ['Required.', 'Other'], sku: ['Taken'] }))
    expect(r).toEqual({ fieldErrors: { name: 'Required.', sku: 'Taken' }, nonFieldError: '' })
  })
  it('maps {field: "msg"}', () => {
    expect(mapFieldErrors(axiosErr(400, { name: 'Bad' })).fieldErrors).toEqual({ name: 'Bad' })
  })
  it('accepts a bare response body', () => {
    expect(mapFieldErrors({ name: ['Bad'] }).fieldErrors).toEqual({ name: 'Bad' })
  })
  it('puts non_field_errors and detail into nonFieldError', () => {
    expect(mapFieldErrors(axiosErr(400, { non_field_errors: ['Mismatch'] }))).toEqual({
      fieldErrors: {}, nonFieldError: 'Mismatch',
    })
    expect(mapFieldErrors(axiosErr(400, { detail: 'Not allowed' })).nonFieldError).toBe('Not allowed')
    expect(mapFieldErrors({ non_field_errors: ['A'], detail: 'B', x: ['y'] })).toEqual({
      fieldErrors: { x: 'y' }, nonFieldError: 'A B',
    })
  })
  it('flattens nested list-of-objects with dotted keys', () => {
    const r = mapFieldErrors(axiosErr(400, { lines: [{}, { qty: ['Too low'], rate: ['Bad'] }] }))
    expect(r.fieldErrors).toEqual({ 'lines.1.qty': 'Too low', 'lines.1.rate': 'Bad' })
  })
  it('handles nested object errors and nested non-field messages', () => {
    expect(mapFieldErrors({ address: { pincode: ['Bad'] } }).fieldErrors).toEqual({ 'address.pincode': 'Bad' })
    expect(mapFieldErrors({ lines: [{ non_field_errors: ['x'] }] }).fieldErrors).toEqual({
      'lines.0.non_field_errors': 'x',
    })
  })
  it('handles a top-level array body as non-field', () => {
    expect(mapFieldErrors(axiosErr(400, ['Something wrong'])).nonFieldError).toBe('Something wrong')
  })
  it('uses apiErrorMessage for non-400 errors', () => {
    const r = mapFieldErrors(axiosErr(403, { detail: 'nope' }))
    expect(r.fieldErrors).toEqual({})
    expect(r.nonFieldError).toBe('You do not have permission to perform this action.')
    expect(mapFieldErrors(axiosErr(500, {})).nonFieldError).toMatch(/went wrong/)
  })
  it('handles network failures (no response)', () => {
    const r = mapFieldErrors({ isAxiosError: true, request: {}, message: 'Network Error' })
    expect(r.fieldErrors).toEqual({})
    expect(r.nonFieldError).toBeTruthy()
  })
  it('handles a 400 with an HTML/string body and empty input', () => {
    expect(mapFieldErrors(axiosErr(400, 'bad request')).nonFieldError).toBe('bad request')
    expect(mapFieldErrors(null)).toEqual({ fieldErrors: {}, nonFieldError: '' })
    expect(mapFieldErrors(undefined)).toEqual({ fieldErrors: {}, nonFieldError: '' })
  })
})
