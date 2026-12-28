import { describe, expect, it } from 'vitest'
import { Timestamp } from 'firebase/firestore'
import {
  MAX_PHOTO_BYTES, MEDICAL_FLAGS, balanceOwed, checkArea, fitWithin, matchesPerson, photoPath,
  photosProblem, photoType, safetyAlerts, settingsOf, stopAlerts, totalShots,
} from '../../src/utils/clinical'
import type { ClientPackage, MedicalProfile, Reservation } from '../../src/types'

const TODAY = new Date(2026, 5, 15)
const fresh = (m: MedicalProfile = {}): MedicalProfile =>
  ({ fitzpatrick: 3, updated_at: Timestamp.fromDate(new Date(2026, 4, 1)), ...m })
const keys = (m?: MedicalProfile | null) => safetyAlerts(m, TODAY).map(a => a.key)

describe('safetyAlerts', () => {
  it('says nothing about a clean, recent profile', () => {
    expect(safetyAlerts(fresh(), TODAY)).toEqual([])
  })

  it('treats a file nobody filled in as something to acknowledge, not as all clear', () => {
    for (const m of [undefined, null]) {
      expect(safetyAlerts(m, TODAY)).toMatchObject([{ key: 'missing', level: 'stop' }])
    }
  })

  it.each(['pregnant', 'isotretinoin', 'active_skin_infection', 'photosensitizing_meds', 'epilepsy'] as const)(
    '%s is a stop', key => {
      expect(safetyAlerts(fresh({ [key]: true }), TODAY)).toMatchObject([{ key, level: 'stop' }])
    })

  it.each(['breastfeeding', 'keloid_history', 'recent_tan', 'herpes_history', 'pacemaker', 'diabetes'] as const)(
    '%s is a caution', key => {
      expect(safetyAlerts(fresh({ [key]: true }), TODAY)).toMatchObject([{ key, level: 'caution' }])
    })

  it('has an alert for every question asked', () => {
    const all = Object.fromEntries(MEDICAL_FLAGS.map(f => [f.key, true]))
    expect(safetyAlerts(fresh(all), TODAY)).toHaveLength(MEDICAL_FLAGS.length)
  })

  it('flags skin 5 and 6 only, and a type nobody set', () => {
    expect(keys(fresh({ fitzpatrick: 4 }))).toEqual([])
    expect(keys(fresh({ fitzpatrick: 5 }))).toEqual(['dark_skin'])
    expect(keys(fresh({ fitzpatrick: 6 }))).toEqual(['dark_skin'])
    expect(keys(fresh({ fitzpatrick: null }))).toEqual(['no_skin_type'])
  })

  it('asks for an update after six months, or when nobody knows how old it is', () => {
    const on = (y: number, m: number, d: number) => fresh({ updated_at: Timestamp.fromDate(new Date(y, m, d)) })
    expect(keys(on(2025, 11, 16))).toEqual([])
    expect(keys(on(2025, 11, 14))).toEqual(['outdated'])
    expect(keys({ fitzpatrick: 3 })).toEqual(['outdated'])
  })

  it('puts stops first and repeats what she wrote', () => {
    const alerts = safetyAlerts(fresh({ diabetes: true, pregnant: true, allergies: ' بنسلين ' }), TODAY)
    expect(alerts.map(a => a.key)).toEqual(['pregnant', 'diabetes', 'allergies'])
    expect(alerts[2].text).toContain('بنسلين')
    expect(stopAlerts(alerts)).toHaveLength(1)
  })

  it('never names an energy setting', () => {
    const all = Object.fromEntries(MEDICAL_FLAGS.map(f => [f.key, true]))
    for (const a of safetyAlerts(fresh({ ...all, fitzpatrick: 6 }), TODAY)) {
      expect(a.text).not.toMatch(/J\/cm|جول|\d+\s*(ms|nm|Hz)/)
    }
  })
})

describe('checkArea', () => {
  it('reads Arabic digits and leaves blanks as null', () => {
    const { area, errors } = checkArea({ area: ' الإبط ', fluence: '١٨٫٥', shots: '٣٠٠', spot_size: '' })
    expect(errors).toEqual({})
    expect(area).toEqual({
      area: 'الإبط', fluence: 18.5, pulse_width: null, spot_size: null, frequency: null, shots: 300,
    })
  })

  it.each([
    ['fluence', '201'], ['fluence', '-1'], ['pulse_width', '1001'], ['spot_size', '41'],
    ['frequency', '21'], ['shots', '50001'], ['shots', '10.5'], ['shots', 'abc'],
  ] as const)('refuses %s = %s', (key, value) => {
    expect(checkArea({ area: 'x', [key]: value }).errors).toHaveProperty(key)
  })

  it('accepts the limits themselves and refuses an unnamed area', () => {
    expect(checkArea({ area: 'x', fluence: 200, pulse_width: 1000, spot_size: 40, frequency: 20, shots: 50000 }).errors).toEqual({})
    expect(checkArea({ area: '  ' }).errors).toHaveProperty('area')
  })

  it('totals shots, and copies settings without them', () => {
    const areas = [{ area: 'a', fluence: 10, shots: 100 }, { area: 'b', shots: null }, { area: 'c', shots: 50 }]
    expect(totalShots(areas)).toBe(150)
    expect(settingsOf(areas)[0]).toMatchObject({ area: 'a', fluence: 10, shots: null })
  })
})

describe('photos', () => {
  const file = (name: string, type = 'image/jpeg', size = 1000) => ({ name, type, size })

  it('accepts pictures, including an iPhone one Windows gives no type', () => {
    expect(photosProblem([file('a.jpg'), file('IMG_1.HEIC', '')])).toBeNull()
    expect(photoType(file('IMG_1.HEIC', ''))).toBe('image/heic')
  })

  it.each([
    [file('a.pdf', 'application/pdf')], [file('a.svg', 'image/svg+xml')], [file('a.gif', 'image/gif')],
    [file('noext', '')], [file('a.jpg', 'image/jpeg', 0)], [file('a.jpg', 'image/jpeg', MAX_PHOTO_BYTES)],
  ])('refuses %o', bad => { expect(photosProblem([bad])).toContain(bad.name) })

  it('counts the ones already there', () => {
    const ten = Array.from({ length: 10 }, (_, i) => file(`${i}.jpg`))
    expect(photosProblem(ten)).toBeNull()
    expect(photosProblem(ten, 1)).toContain('10')
  })

  it('shrinks to fit and never enlarges', () => {
    expect(fitWithin(4000, 3000)).toEqual({ width: 1600, height: 1200 })
    expect(fitWithin(3000, 4000)).toEqual({ width: 1200, height: 1600 })
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 })
  })

  it('builds paths that are random and stay in their folder', () => {
    const a = photoPath('treatments', '../x/sara', 'image/jpeg')
    expect(a).toMatch(/^treatments\/xsara\/[0-9a-f-]{36}\.jpg$/)
    expect(photoPath('treatments', '../x/sara', 'image/jpeg')).not.toBe(a)
  })
})

describe('matchesPerson', () => {
  const sara = { name: 'سارة أحمد', phone: '+201012345678' }
  it.each(['ساره', 'احمد', '٠١٠١٢', '01012345678', '+201012345678', '201012', '345 678', ''])(
    'finds her by «%s»', q => { expect(matchesPerson(q, sara)).toBe(true) })
  it.each(['منى', '0111', '999'])('does not find her by «%s»', q => {
    expect(matchesPerson(q, sara)).toBe(false)
  })
})

describe('balanceOwed', () => {
  const visit = (v: object) => ({ status: 'completed', price_at_booking: 500, paid_amount: 200, ...v }) as Reservation
  const pkg = (v: object) => ({ status: 'active', branch: 'laser', price: 1000, paid_amount: 400, ...v }) as ClientPackage

  it('keeps the two lines apart and skips what never happened', () => {
    expect(balanceOwed(
      [visit({}), visit({ branch: 'consult' }), visit({ status: 'cancelled' }), visit({ status: 'no_show' })],
      [pkg({}), pkg({ status: 'cancelled' }), pkg({ status: 'finished', paid_amount: 1000 })],
    )).toEqual({ laser: 900, consult: 300, total: 1200 })
  })
})
