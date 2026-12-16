import { describe, expect, it, vi, afterEach } from 'vitest'
import {
  required, gstin, gstinCheckChar, phone, email, pincode, hsn, stateCode, gstinMatchesState,
  positiveNumber, nonNegativeNumber, maxDecimals, dateNotFuture, validateForm, keepSaved, contactPhone,
} from '../utils/validators'

// Independent reference implementation (uses charCode arithmetic, not the module's table).
function refCheck(first14) {
  const val = (c) => (c >= 'A' ? c.charCodeAt(0) - 55 : c.charCodeAt(0) - 48)
  let total = 0
  ;[...first14].forEach((c, i) => {
    const p = val(c) * (i % 2 ? 2 : 1)
    total += (p - (p % 36)) / 36 + (p % 36)
  })
  const r = (36 - (total % 36)) % 36
  return String.fromCharCode(r < 10 ? 48 + r : 55 + r)
}
const make = (first14) => first14 + refCheck(first14)

describe('required', () => {
  it.each([null, undefined, '', '   '])('rejects %j', (v) => {
    expect(required(v)).toBe('This field is required')
  })
  it.each(['a', 0, '0', false])('accepts %j', (v) => expect(required(v)).toBeNull())
})

describe('gstin', () => {
  const samples = ['27AAPFU0939F1ZV', make('29AAACR5055K1Z'), make('07AABCU9603R1Z'), make('33ABCDE1234F1Z'), make('38AAAAA0000A1Z')]
  it('public sample is valid per the reference checksum', () => {
    expect(refCheck('27AAPFU0939F1Z')).toBe('V')
  })
  it.each(samples)('accepts %s', (g) => {
    expect(gstin(g)).toBeNull()
    expect(gstinCheckChar(g.slice(0, 14))).toBe(g[14])
  })
  it('is case-insensitive and trims', () => {
    expect(gstin(' 27aapfu0939f1zv ')).toBeNull()
  })
  it('treats empty as valid', () => {
    expect(gstin('')).toBeNull()
    expect(gstin(null)).toBeNull()
  })
  it('rejects wrong length', () => {
    expect(gstin('27AAPFU0939F1Z')).toBe('GSTIN must be 15 characters')
    expect(gstin('27AAPFU0939F1ZVV')).toBe('GSTIN must be 15 characters')
  })
  it('rejects bad format', () => {
    expect(gstin('00AAPFU0939F1ZV')).toBe('GSTIN format is invalid') // state 00
    expect(gstin('39AAPFU0939F1ZV')).toBe('GSTIN format is invalid') // state 39
    expect(gstin('27AAPF10939F1ZV')).toBe('GSTIN format is invalid') // digit in PAN letters
    expect(gstin('27AAPFUA939F1ZV')).toBe('GSTIN format is invalid')
    expect(gstin('27AAPFU09391' + '1ZV')).toBe('GSTIN format is invalid') // PAN check must be letter
    expect(gstin('27AAPFU0939F0ZV')).toBe('GSTIN format is invalid') // entity code 0
    expect(gstin('27AAPFU0939F1XV')).toBe('GSTIN format is invalid') // 14th must be Z
    expect(gstin('27AAPFU0939F1Z-')).toBe('GSTIN format is invalid')
  })
  it('rejects wrong check digit for every mutated last char', () => {
    const good = '27AAPFU0939F1ZV'
    for (const c of '0123456789ABCDEFGHIJKLMNOPQRSTUWXYZ') {
      expect(gstin(good.slice(0, 14) + c)).toBe('GSTIN check digit is wrong')
    }
  })
  it('detects a mutated body character', () => {
    expect(gstin('27AAPFU0938F1ZV')).toBe('GSTIN check digit is wrong')
  })
})

describe('phone', () => {
  it.each(['9876543210', '6000000000', '+91 98765 43210', '+91-9876543210', '919876543210', '09876543210', '98765-43210', ' 9876543210 '])(
    'accepts %s', (v) => expect(phone(v)).toBeNull())
  it.each(['5876543210', '987654321', '98765432100', 'abcdefghij', '+1 9876543210', '0098765432', '91 98765', '98765@43210'])(
    'rejects %s', (v) => expect(phone(v)).toBe('Enter a valid 10-digit mobile number'))
  it('empty is valid', () => expect(phone('')).toBeNull())
})

describe('email', () => {
  it.each(['a@b.co', 'first.last+tag@example.in', 'x@sub.domain.com'])('accepts %s', (v) => expect(email(v)).toBeNull())
  it.each(['plain', 'a@b', 'a@@b.com', 'a b@c.com', '@b.com', 'a@b.c'])('rejects %s', (v) =>
    expect(email(v)).toBe('Enter a valid email address'))
  it('empty is valid', () => expect(email(undefined)).toBeNull())
})

describe('pincode', () => {
  it.each(['110001', '400001', '999999'])('accepts %s', (v) => expect(pincode(v)).toBeNull())
  it.each(['012345', '11000', '1100011', '11000a', '110 001'])('rejects %s', (v) =>
    expect(pincode(v)).toBe('Pincode must be 6 digits'))
  it('empty is valid', () => expect(pincode('')).toBeNull())
})

describe('hsn', () => {
  it.each(['1234', '123456', '12345678', '0101'])('accepts %s', (v) => expect(hsn(v)).toBeNull())
  it.each(['123', '12345', '1234567', '123456789', '12a4', '12.34'])('rejects %s', (v) =>
    expect(hsn(v)).toBe('HSN must be 4, 6 or 8 digits'))
  it('empty is valid', () => expect(hsn('')).toBeNull())
})

describe('stateCode', () => {
  it.each(['01', '09', '10', '27', '38', '96', '97'])('accepts %s', (v) => expect(stateCode(v)).toBeNull())
  it.each(['00', '39', '95', '98', '7', '007', 'AB'])('rejects %s', (v) =>
    expect(stateCode(v)).toBe('Enter a valid 2-digit state code'))
  it('empty is valid', () => expect(stateCode('')).toBeNull())
})

describe('gstinMatchesState', () => {
  it('passes when prefix matches', () => {
    expect(gstinMatchesState('27AAPFU0939F1ZV', '27')).toBeNull()
    expect(gstinMatchesState('07AAPFU0939F1ZV', '7')).toBeNull()
  })
  it('fails on mismatch', () => {
    expect(gstinMatchesState('27AAPFU0939F1ZV', '29')).toMatch(/does not match/)
  })
  it('passes when either is empty', () => {
    expect(gstinMatchesState('', '27')).toBeNull()
    expect(gstinMatchesState('27AAPFU0939F1ZV', '')).toBeNull()
  })
})

describe('numbers', () => {
  it('positiveNumber', () => {
    expect(positiveNumber('1')).toBeNull()
    expect(positiveNumber(0.01)).toBeNull()
    expect(positiveNumber('0')).not.toBeNull()
    expect(positiveNumber(-1)).not.toBeNull()
    expect(positiveNumber('abc')).not.toBeNull()
    expect(positiveNumber('')).toBeNull()
    expect(positiveNumber(Infinity)).not.toBeNull()
  })
  it('nonNegativeNumber', () => {
    expect(nonNegativeNumber('0')).toBeNull()
    expect(nonNegativeNumber(5)).toBeNull()
    expect(nonNegativeNumber('-0.1')).not.toBeNull()
    expect(nonNegativeNumber('x')).not.toBeNull()
    expect(nonNegativeNumber(null)).toBeNull()
  })
  it('maxDecimals', () => {
    const two = maxDecimals(2)
    expect(two('1.25')).toBeNull()
    expect(two('10')).toBeNull()
    expect(two(1.5)).toBeNull()
    expect(two('1.')).toBeNull()
    expect(two('1.255')).toBe('Use at most 2 decimal places')
    expect(maxDecimals(1)('1.25')).toBe('Use at most 1 decimal place')
    expect(maxDecimals(0)('1.5')).toBe('Use at most 0 decimal places')
    expect(two('')).toBeNull()
  })
})

describe('dateNotFuture', () => {
  afterEach(() => vi.useRealTimers())
  it('compares against local today', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 5, 15, 23, 30))
    expect(dateNotFuture('2026-06-15')).toBeNull()
    expect(dateNotFuture('2026-06-14')).toBeNull()
    expect(dateNotFuture('2026-06-16')).toBe('Date cannot be in the future')
    expect(dateNotFuture('2027-01-01')).toBe('Date cannot be in the future')
  })
  it('rejects malformed or impossible dates', () => {
    expect(dateNotFuture('15-06-2026')).toBe('Enter a valid date')
    expect(dateNotFuture('2026-02-30')).toBe('Enter a valid date')
    expect(dateNotFuture('2026-13-01')).toBe('Enter a valid date')
  })
  it('empty is valid', () => expect(dateNotFuture('')).toBeNull())
})

describe('validateForm', () => {
  it('returns only failing fields with first message', () => {
    const errors = validateForm(
      { name: '', gstin: '27AAPFU0939F1ZX', phone: '9876543210', qty: '0' },
      {
        name: [required],
        gstin: [required, gstin],
        phone: [required, phone],
        qty: [required, positiveNumber, maxDecimals(2)],
      },
    )
    expect(errors).toEqual({
      name: 'This field is required',
      gstin: 'GSTIN check digit is wrong',
      qty: 'Must be greater than 0',
    })
  })
  it('returns {} when all pass and passes values as 2nd arg', () => {
    const cross = (v, all) => (v === all.other ? null : 'mismatch')
    expect(validateForm({ a: 'x', other: 'x' }, { a: [required, cross] })).toEqual({})
    expect(validateForm({ a: 'x', other: 'y' }, { a: [cross] })).toEqual({ a: 'mismatch' })
    expect(validateForm({}, {})).toEqual({})
  })
})

import { dateRangeErrors } from '../utils/validators'

describe('dateRangeErrors', () => {
  it('accepts a valid past range and a single day', () => {
    expect(dateRangeErrors('2026-01-01', '2026-01-31')).toEqual({})
    expect(dateRangeErrors('2026-01-05', '2026-01-05')).toEqual({})
  })
  it('flags missing ends and an inverted range', () => {
    expect(Object.keys(dateRangeErrors('', ''))).toEqual(['from', 'to'])
    expect(dateRangeErrors('2026-02-01', '2026-01-01').to).toMatch(/on or after/)
  })
  it('allows a future end date', () => {
    expect(dateRangeErrors('2026-01-01', '2999-01-01')).toEqual({})
  })
})

describe('keepSaved', () => {
  it('passes the unchanged saved value and checks anything else', () => {
    const rule = keepSaved('022-2345', contactPhone)
    expect(rule('022-2345')).toBeNull()
    expect(rule(' 022-2345 ')).toBeNull()
    expect(rule('12345')).toBeTruthy()
  })
  it('checks in full when nothing was saved', () => {
    expect(keepSaved('', contactPhone)('12345')).toBeTruthy()
  })
})

describe('contactPhone', () => {
  it('accepts mobiles, landlines, several numbers and email', () => {
    expect(contactPhone('9876543210')).toBeNull()
    expect(contactPhone('022-23456789')).toBeNull()
    expect(contactPhone('9876543210 / 022-23456789')).toBeNull()
    expect(contactPhone('shop@example.com')).toBeNull()
    expect(contactPhone('')).toBeNull()
  })
  it('rejects short numbers and bad email', () => {
    expect(contactPhone('12345')).toBeTruthy()
    expect(contactPhone('a@b')).toBeTruthy()
  })
})
