/**
 * Fills the LOCAL emulators with made-up data, so the dashboard can be tried
 * without going near the clinic's real database.
 *
 *   npm run emulators      # one terminal
 *   npm run seed:local     # another, once
 *   npm run dev:local      # then open the site
 *
 * It only ever talks to 127.0.0.1 — there is no way to point it elsewhere.
 */
const PROJECT = process.env.VITE_EMULATOR_PROJECT ?? 'demo-reem'
const FS = `http://127.0.0.1:8080/v1/projects/${PROJECT}/databases/(default)/documents`
const AUTH = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts'
const OWNER = { 'Content-Type': 'application/json', Authorization: 'Bearer owner' }

function encode(v) {
  if (v === null || v === undefined) return { nullValue: null }
  if (v instanceof Date) return { timestampValue: v.toISOString() }
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encode) } }
  if (typeof v === 'object') return { mapValue: { fields: fieldsOf(v) } }
  if (typeof v === 'boolean') return { booleanValue: v }
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }
  return { stringValue: String(v) }
}
const fieldsOf = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, encode(v)]))

async function put(path, data) {
  const res = await fetch(`${FS}/${path}`, {
    method: 'PATCH', headers: OWNER, body: JSON.stringify({ fields: fieldsOf(data) }),
  })
  if (!res.ok) throw new Error(`${path}: ${await res.text()}`)
}

async function account(email, password) {
  const call = kind => fetch(`${AUTH}:${kind}?key=fake`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  }).then(r => r.json())
  const made = await call('signUp')
  const uid = made.localId ?? (await call('signInWithPassword')).localId
  if (!uid) throw new Error(`auth ${email}: ${JSON.stringify(made)}`)
  return uid
}

const day = n => {
  const d = new Date()
  d.setDate(d.getDate() + n)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const at = n => { const d = new Date(); d.setDate(d.getDate() + n); return d }
const base = { deleted_at: null }

const PASSWORD = 'local-1234'
const team = {
  owner: ['owner@local.test', 'المدير العام', 'super_admin'],
  doctor: ['doctor@local.test', 'د. تجربة', 'admin'],
  desk: ['desk@local.test', 'أسيستانت تجربة', 'staff'],
}
const uid = {}
for (const [key, [email, name, role]] of Object.entries(team)) {
  uid[key] = await account(email, PASSWORD)
  await put(`users/${uid[key]}`, { ...base, uid: uid[key], email, name, role, phone: '', is_active: true, created_at: at(-90) })
}

const services = [
  ['laser', { name: 'ليزر إزالة الشعر', branch: 'laser', parent_id: null, duration_minutes: 30, price: 600 }],
  ['candela', { name: 'كانديلا', parent_id: 'laser', branch: 'laser' }],
  ['alex', { name: 'ألكسندرايت', parent_id: 'laser', branch: 'laser' }],
  ['fullbody', { name: 'جسم كامل', branch: 'laser', parent_id: null, duration_minutes: 60, price: 1500 }],
  ['consult', { name: 'كشف جلدية', branch: 'consult', parent_id: null, duration_minutes: 20, price: 300 }],
]
await Promise.all(services.map(([id, s]) => put(`services/${id}`, { ...base, is_active: true, description: '', created_at: at(-90), ...s })))

const people = ['سارة أحمد', 'منى علي', 'هبة محمود', 'نور حسن', 'دينا سمير', 'ياسمين فؤاد', 'رنا خالد', 'مريم عادل']
await Promise.all(people.map((name, i) => put(`clients/c${i}`, {
  ...base, name, phone: `+20100000000${i}`, age: 22 + i, source: 'walk-in', notes: '', created_at: at(-80 + i * 9),
  medical: i === 0
    ? { fitzpatrick: 4, isotretinoin: true, allergies: 'بنسلين', updated_at: at(-10) }
    : i < 5 ? { fitzpatrick: 3, updated_at: at(-20) } : null,
})))
const who = i => ({ client_id: `c${i}`, client_name: people[i], client_phone: `+20100000000${i}` })

await put('packages/six', { ...base, name: '٦ جلسات ليزر', branch: 'laser', service_ids: ['laser'], sessions: 6, price: 3000, validity_days: 365, description: '', is_active: true, created_at: at(-60) })
await put('client_packages/k1', {
  ...base, ...{ client_id: 'c1', client_name: people[1] }, template_id: 'six', name: '٦ جلسات ليزر', branch: 'laser', service_ids: ['laser'],
  sessions_total: 6, sessions_used: 2, price: 3000, paid_amount: 2000, payment_status: 'partial', last_payment_id: 'kp1', last_reservation_id: null,
  sold_at: day(-40), expires_at: day(10), status: 'active', sold_by: uid.desk, sold_by_name: team.desk[1], created_at: at(-40),
})
const pay = (id, i, amount, date, over) => put(`payments/${id}`, {
  ...base, kind: 'payment', branch: 'laser', client_id: `c${i}`, client_name: people[i], reservation_id: null, package_id: null, amount,
  method: ['cash', 'instapay', 'card'][i % 3], note: '', date, month: date.slice(0, 7), staff_id: uid.desk, staff_name: team.desk[1], created_at: at(0), ...over,
})
await pay('kp1', 1, 2000, day(-40), { package_id: 'k1' })

const jobs = []
for (let n = 1; n <= 45; n++) {
  const i = n % people.length
  const consult = n % 4 === 0
  const status = n % 9 === 0 ? 'no_show' : n % 13 === 0 ? 'cancelled' : 'completed'
  const price = status === 'completed' ? (consult ? 300 : 600) : 0
  const paid = status === 'completed' ? (n % 10 === 0 ? price / 2 : price) : 0
  const date = day(-n)
  jobs.push(put(`reservations/h${n}`, {
    ...base, ...who(i), service_id: consult ? 'consult' : 'candela', service_name: consult ? 'كشف جلدية' : 'ليزر إزالة الشعر — كانديلا',
    branch: consult ? 'consult' : 'laser', duration_minutes: consult ? 20 : 30, date, time: `${String(9 + (n % 12)).padStart(2, '0')}:00`,
    status, booked_by: n % 3 ? 'staff' : 'client', admin_id: uid.desk, price_at_booking: price, priced_at: price ? at(-n) : null,
    completed_at: price ? at(-n) : null, paid_amount: paid, payment_status: !price ? 'unpaid' : paid < price ? 'partial' : 'paid',
    performed_by: uid.doctor, performed_by_name: team.doctor[1], last_payment_id: paid ? `h${n}` : null, notes: '', created_at: at(-n - 3),
  }))
  if (paid) jobs.push(pay(`h${n}`, i, paid, date, { reservation_id: `h${n}`, branch: consult ? 'consult' : 'laser' }))
}
const upcoming = [
  ['t1', 0, 'candela', 0, '10:00', 'confirmed'], ['t2', 1, 'candela', 0, '10:00', 'confirmed'], ['t3', 2, 'fullbody', 0, '12:00', 'confirmed'],
  ['t4', 3, 'consult', 0, '12:00', 'confirmed'], ['t5', 4, 'alex', 1, '15:00', 'confirmed'], ['t6', 5, 'consult', 1, '11:00', 'confirmed'],
]
for (const [id, i, s, d, time, status] of upcoming) {
  const consult = s === 'consult'
  jobs.push(put(`reservations/${id}`, {
    ...base, ...who(i), service_id: s, service_name: services.find(x => x[0] === s)[1].name, branch: consult ? 'consult' : 'laser',
    duration_minutes: s === 'fullbody' ? 60 : consult ? 20 : 30, date: day(d), time, status, booked_by: 'staff', admin_id: uid.desk,
    price_at_booking: 0, priced_at: null, paid_amount: 0, payment_status: 'unpaid', notes: '', created_at: at(-2),
  }))
}
jobs.push(put('reservations/web1', {
  ...base, client_id: null, client_name: 'زائرة من الموقع', client_phone: '+201000000099', service_id: 'candela', service_name: 'ليزر إزالة الشعر — كانديلا',
  branch: 'laser', duration_minutes: 30, date: day(1), time: '13:00', status: 'pending', booked_by: 'client', admin_id: null,
  price_at_booking: 0, priced_at: null, paid_amount: 0, payment_status: 'unpaid', notes: '', created_at: at(0),
}))
jobs.push(put('devices/d1', { ...base, name: 'Candela GentleMax', model: 'Pro', serial: 'LOCAL-1', branch: 'laser', status: 'active', shots_count: 172000, lamp_started_at_shots: 0, lamp_life_shots: 200000, last_maintenance: day(-150), next_maintenance: day(9), notes: '', created_at: at(-300) }))
jobs.push(put('inventory/gel', { ...base, name: 'جل تبريد', unit: 'عبوة', branch: 'laser', quantity: 2, min_quantity: 5, unit_cost: 80, expires_at: day(20), supplier: '', notes: '', last_movement_id: null, created_at: at(-60) }))
jobs.push(put('expenses/e1', { ...base, title: 'فاتورة كهربا', category: 'electricity', amount: 900, branch: 'laser', date: day(-3), month: day(-3).slice(0, 7), note: '', created_by: uid.owner, created_by_name: team.owner[1], created_at: at(-3) }))
await Promise.all(jobs)

console.log(`تمام — ادخلي بـ owner@local.test أو doctor@local.test أو desk@local.test والباسورد ${PASSWORD}`)
