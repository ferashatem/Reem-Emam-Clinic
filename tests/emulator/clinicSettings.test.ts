import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  bookingsOnNewDaysOff, clinicInfoErrors, partnersError, readClinicInfo, readPartners,
  saveBookingSettings, saveClinicInfo, savePartners,
} from '../../src/services/clinicSettings'
import { getContactRequests, readContactRequest, setContactHandled } from '../../src/services/contactRequests'
import { getPublicSettings } from '../../src/services/settings'
import { inDays, login, peek, reset, seed, seedBooking, startEnv } from './helpers'

beforeAll(startEnv)
beforeEach(async () => { await reset(); await login('owner') })

const INFO = { name: 'ريم غلو هاوس', phone: '٠٢ ٢٥١٢-٣٤٥٦', address: 'التجمع', review_link: 'https://g.page/r/x' }
const OPEN = { booking_enabled: true, closed_dates: [] as string[], closed_weekdays: [] as number[] }

describe('clinic details', () => {
  it('are cleaned and saved without touching the partners', async () => {
    await savePartners({ laser: ['ريم', ' رانيا '], consult: ['ريم'] })
    await saveClinicInfo(INFO)
    const saved = await peek('settings/clinic')
    expect(saved).toMatchObject({ phone: '0225123456', partners_by_branch: { laser: ['ريم', 'رانيا'], consult: ['ريم'] } })
    expect(readClinicInfo(saved!)).toMatchObject({ name: INFO.name })
    await savePartners({ laser: ['ريم'], consult: ['ريم'] })
    expect((await peek('settings/clinic'))?.partners_by_branch.laser).toEqual(['ريم'])
  })

  it('refuse a bad name, phone or link', async () => {
    expect(clinicInfoErrors({ ...INFO, phone: '', review_link: '' })).toEqual({})
    for (const bad of [{ name: ' ' }, { phone: 'abc' }, { review_link: 'http://x.com' }, { review_link: 'g.page/x' }, { address: 'س'.repeat(201) }]) {
      await expect(saveClinicInfo({ ...INFO, ...bad })).rejects.toThrow()
    }
    expect(await peek('settings/clinic')).toBeUndefined()
  })

  it('are the owner’s alone', async () => {
    for (const who of ['doctor', 'desk'] as const) {
      await login(who)
      await expect(saveClinicInfo(INFO)).rejects.toThrow()
      await expect(savePartners({ laser: ['ريم'], consult: ['ريم'] })).rejects.toThrow()
      await expect(saveBookingSettings(OPEN)).rejects.toThrow()
    }
  })
})

describe('partners', () => {
  it('need one to ten different names', async () => {
    expect(partnersError(['ريم', 'رانيا'])).toBeNull()
    expect(partnersError([])).toMatch(/واحدة على الأقل/)
    expect(partnersError(['ريم', ' '])).toMatch(/اسم كل/)
    expect(partnersError(['Reem', ' reem '])).toMatch(/متكرر/)
    expect(partnersError(Array.from({ length: 11 }, (_, i) => `شريكة ${i}`))).toMatch(/أقصى/)
    await expect(savePartners({ laser: ['ريم'], consult: [] })).rejects.toThrow(/عيادة الكشف/)
  })

  it('fall back the way the books do', () => {
    expect(readPartners(null)).toEqual({ laser: ['ريم', 'رانيا'], consult: ['ريم', 'رانيا'] })
    expect(readPartners({ partners: ['هدى'] })).toEqual({ laser: ['هدى'], consult: ['ريم', 'رانيا'] })
  })
})

describe('days off', () => {
  it('are saved sorted and once each, and refused when they make no sense', async () => {
    const [a, b] = [inDays(2), inDays(5)]
    await saveBookingSettings({ booking_enabled: false, closed_dates: [b, a, b], closed_weekdays: [5, 0, 5] })
    expect(await getPublicSettings()).toEqual({ booking_enabled: false, closed_dates: [a, b], closed_weekdays: [0, 5] })
    await expect(saveBookingSettings({ ...OPEN, closed_dates: ['2027-02-31'] })).rejects.toThrow(/تاريخ/)
    await expect(saveBookingSettings({ ...OPEN, closed_weekdays: [7] })).rejects.toThrow(/يوم/)
    await expect(saveBookingSettings({ ...OPEN, closed_weekdays: [0, 1, 2, 3, 4, 5, 6] })).rejects.toThrow(/الأسبوع كله/)
  })

  it('count only the live bookings the change newly closes', async () => {
    const day = inDays(4)
    await seedBooking('live', { date: day })
    await seedBooking('dead', { date: day, status: 'cancelled' })
    await seedBooking('past', { date: inDays(-7) })
    const [y, m, d] = day.split('-').map(Number)
    const weekly = { ...OPEN, closed_weekdays: [new Date(y, m - 1, d).getDay()] }
    expect((await bookingsOnNewDaysOff(OPEN, { ...OPEN, closed_dates: [day] })).map(r => r.id)).toEqual(['live'])
    expect((await bookingsOnNewDaysOff(OPEN, weekly)).map(r => r.id)).toEqual(['live'])
    expect(await bookingsOnNewDaysOff(weekly, { ...weekly, closed_dates: [day] })).toEqual([])
  })
})

describe('contact requests', () => {
  it('are read whatever a stranger put in them, and marked once', async () => {
    await seed('contact_requests/a', { name: 'سارة', phone: '01012345678', service: { x: 1 } })
    expect(readContactRequest('b', { name: 5, created_at: 'yesterday' })).toMatchObject({ name: '', created_at: null })
    await login('doctor')
    expect(await getContactRequests()).toMatchObject([{ id: 'a', service: '', handled_at: null }])
    await setContactHandled('a', true, { uid: 'x', name: 'د. ريم' })
    expect((await getContactRequests())[0]).toMatchObject({ handled_by_name: 'د. ريم' })
    await expect(setContactHandled('a', true)).rejects.toThrow(/شاشة تانية/)
    await setContactHandled('a', false)
    await expect(setContactHandled('ghost', true)).rejects.toThrow(/مش موجود/)
    await login('desk')
    await expect(setContactHandled('a', true)).rejects.toThrow()
  })
})
