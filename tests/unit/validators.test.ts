import { describe, expect, it } from 'vitest'
import {
  isISODate, isTimeHM, normalizePhone, parseAmount, parseNumber, validateEgyptianPhone,
} from '../../src/utils/validators'

describe('phones', () => {
  it.each([
    ['01012345678'], ['+201012345678'], ['00201012345678'], ['1012345678'],
    ['٠١٠١٢٣٤٥٦٧٨'], ['010 1234-5678'],
    // Copied out of WhatsApp or the contacts app, with invisible direction marks.
    ['\u202A+201012345678\u202C'], ['+\u200E201012345678'], ['\u2066010 1234 5678\u2069'],
  ])('%s is the same number', raw => {
    expect(validateEgyptianPhone(raw)).toBe(true)
    expect(normalizePhone(raw)).toBe('+201012345678')
  })
  it.each([[''], ['0101234567'], ['010123456789'], ['01312345678'], ['01,12345678'], ['abc']])(
    'refuses %s', raw => expect(validateEgyptianPhone(raw)).toBe(false)
  )
})

describe('numbers', () => {
  it('reads Arabic digits and keeps piastres to two places', () => {
    expect(parseAmount('١٥٠٫٥')).toEqual({ ok: true, value: 150.5 })
    expect(parseAmount('10.005')).toEqual({ ok: true, value: 10.01 })
  })
  it.each([[''], ['0'], ['-1'], ['1e9'], ['Infinity'], ['12a'], [null]])('refuses %s as money', raw =>
    expect(parseAmount(raw).ok).toBe(false)
  )
  it('holds whole numbers to whole', () => {
    expect(parseNumber('2.5', { integer: true }).ok).toBe(false)
    expect(parseNumber('0').ok).toBe(true)
  })
})

describe('dates and times', () => {
  it('knows a real day from a well-formed one', () => {
    expect(isISODate('2028-02-29')).toBe(true)
    expect(isISODate('2027-02-29')).toBe(false)
    expect(isISODate('2027-2-9')).toBe(false)
    expect(isTimeHM('24:00')).toBe(false)
    expect(isTimeHM('09:30')).toBe(true)
  })
})
