import { C } from '../theme'
import { isISODate } from './validators'

/**
 * A small Excel writer: right-to-left sheets with a title, a row of headline
 * figures and tidy tables. CSV can carry none of that — no column widths, so
 * Excel showed the dates as ########.
 *
 * Text is always written as text, never as a formula: names and notes come from
 * outside (the public booking form) and may start with "=".
 */
type Kind = 'text' | 'center' | 'date' | 'money' | 'in' | 'out' | 'count' | 'percent'
type Value = string | number | null | undefined
/** A cell takes its column's kind unless it names its own. */
export type XlsxCell = Value | { value: Value; kind: Kind }

export interface XlsxTable {
  title?: string
  columns: { label: string; kind: Kind }[]
  rows: XlsxCell[][]
  total?: XlsxCell[]
  /** Shown when there are no rows. */
  empty?: string
}

export interface XlsxSheet {
  name: string
  title: string
  subtitle: string
  /** One width per column, in characters. */
  widths: number[]
  /** Headline amounts across the top. */
  cards?: { label: string; value: number }[]
  tables: XlsxTable[]
  /** Keeps everything down to the first table's header on screen and on every printed page, with filters. */
  freeze?: boolean
}

interface Style {
  size?: number
  bold?: boolean
  color?: string
  fill?: string
  border?: boolean
  format?: string
  align?: 'center' | 'right'
  wrap?: boolean
}

const INK = C.text
const LINE = 'E5C9D0'
const HEAD: Style = { bold: true, color: 'FFFFFF', fill: C.primary, border: true, align: 'center', wrap: true }
const CARD: Style = { border: true, align: 'center', fill: C.bg, wrap: true }
const TOTAL: Style = { bold: true, fill: C.primarySoft }

const BODY: Record<Kind, Style> = {
  text: { border: true, align: 'right', wrap: true },
  center: { border: true, align: 'center', wrap: true },
  date: { border: true, align: 'center', format: 'dd/mm/yyyy' },
  money: { border: true, align: 'center' },
  in: { border: true, align: 'center', color: C.green },
  out: { border: true, align: 'center', color: C.red },
  count: { border: true, align: 'center', format: '#,##0' },
  percent: { border: true, align: 'center', format: '0.0%' },
}

const isMoney = (kind: Kind) => kind === 'money' || kind === 'in' || kind === 'out'
/** Piastres only where there are any: "1,500", but "12.50". */
const moneyFormat = (n: number) => Number.isInteger(n) ? '#,##0;[Red]-#,##0' : '#,##0.00;[Red]-#,##0.00'

const escapeXml = (s: string) => s
  // Characters XML can't hold at all would make Excel call the file damaged.
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const columnName = (i: number): string =>
  (i >= 26 ? columnName(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26))

/** Excel counts days from the end of 1899. */
const dateSerial = (iso: string) => Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86_400_000)

/** Collects each distinct look once and hands back its number. */
function styleBook() {
  const list = (first: string[]) => {
    const items = [...first]
    return { items, add: (x: string) => { const i = items.indexOf(x); return i >= 0 ? i : items.push(x) - 1 } }
  }
  const rgb = (c: string) => `rgb="FF${c.replace('#', '')}"`
  const font = (s: Style) =>
    `<font>${s.bold ? '<b/>' : ''}<sz val="${s.size ?? 11}"/><color ${rgb(s.color ?? INK)}/><name val="Arial"/><family val="2"/></font>`
  const side = (n: string) => `<${n} style="thin"><color ${rgb(LINE)}/></${n}>`

  const fonts = list([font({})])
  const fills = list(['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'])
  const borders = list(['<border><left/><right/><top/><bottom/><diagonal/></border>'])
  const formats = list([])
  const xfs = list(['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'])

  const wrapAll = (tag: string, items: string[]) => `<${tag} count="${items.length}">${items.join('')}</${tag}>`
  return {
    id(s: Style): number {
      const fill = s.fill
        ? fills.add(`<fill><patternFill patternType="solid"><fgColor ${rgb(s.fill)}/><bgColor indexed="64"/></patternFill></fill>`) : 0
      const line = s.border ? borders.add(`<border>${['left', 'right', 'top', 'bottom'].map(side).join('')}<diagonal/></border>`) : 0
      const format = s.format ? 164 + formats.add(s.format) : 0
      return xfs.add(
        `<xf numFmtId="${format}" fontId="${fonts.add(font(s))}" fillId="${fill}" borderId="${line}" xfId="0" ` +
        'applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">' +
        `<alignment horizontal="${s.align ?? 'right'}" vertical="center"${s.wrap ? ' wrapText="1"' : ''} readingOrder="2"/></xf>`)
    },
    xml: () =>
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      (formats.items.length ? wrapAll('numFmts', formats.items.map((f, i) =>
        `<numFmt numFmtId="${164 + i}" formatCode="${escapeXml(f)}"/>`)) : '') +
      wrapAll('fonts', fonts.items) + wrapAll('fills', fills.items) + wrapAll('borders', borders.items) +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      wrapAll('cellXfs', xfs.items) +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
  }
}
type StyleBook = ReturnType<typeof styleBook>

function sheetXml(sheet: XlsxSheet, styles: StyleBook, first: boolean): { xml: string; headerRow: number } {
  const last = columnName(sheet.widths.length - 1)
  const rows: string[] = []
  const merges: string[] = []
  let headerRow = 0
  let filter = ''

  const cell = (col: number, value: Value, style: Style) => {
    const at = `r="${columnName(col)}${rows.length + 1}" s="${styles.id(style)}"`
    if (typeof value === 'number' && Number.isFinite(value)) return `<c ${at}><v>${value}</v></c>`
    const text = typeof value === 'number' ? '' : escapeXml(value ?? '')
    return text ? `<c ${at} t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>` : `<c ${at}/>`
  }
  const push = (cells: string[], height?: number) =>
    rows.push(`<row r="${rows.length + 1}"${height ? ` ht="${height}" customHeight="1"` : ''}>${cells.join('')}</row>`)
  const banner = (text: string, style: Style, height: number) => {
    merges.push(`A${rows.length + 1}:${last}${rows.length + 1}`)
    push(sheet.widths.map((_, i) => cell(i, i ? '' : text, style)), height)
  }
  /** Room for the longest text in the row, wrapped to its column. */
  const heightFor = (values: XlsxCell[]) => 8 + 14 * Math.max(1, ...values.map((v, i) =>
    typeof v !== 'string' ? 1
      : v.split('\n').reduce((n, part) => n + Math.max(1, Math.ceil(part.length / (sheet.widths[i] - 2))), 0)))
  const line = (table: XlsxTable, values: XlsxCell[], extra: Style = {}) => push(table.columns.map((column, i) => {
    const given = values[i]
    const { value, kind } = given && typeof given === 'object' ? given : { value: given, kind: column.kind }
    const style = { ...BODY[kind], ...extra }
    if (kind === 'date') {
      return isISODate(value) ? cell(i, dateSerial(value), style) : cell(i, value, { ...style, format: undefined })
    }
    return cell(i, value, isMoney(kind) && typeof value === 'number' ? { ...style, format: moneyFormat(value) } : style)
  }), Math.min(400, heightFor(values)))

  banner(sheet.title, { size: 16, bold: true, color: 'FFFFFF', fill: C.primary, align: 'center' }, 32)
  banner(sheet.subtitle, { color: C.primary, bold: true, fill: C.primarySoft, align: 'center' }, 22)
  push([], 8)

  const cards = sheet.cards ?? []
  for (let i = 0; i < cards.length; i += sheet.widths.length) {
    const some = cards.slice(i, i + sheet.widths.length)
    push(some.map((c, col) => cell(col, c.label, { ...CARD, color: C.primary })), 30)
    push(some.map((c, col) => cell(col, c.value, { ...CARD, bold: true, size: 13, format: moneyFormat(c.value) })), 26)
    push([], 8)
  }

  sheet.tables.forEach((table, i) => {
    if (i) push([], 14)
    if (table.title) banner(table.title, { bold: true, size: 13, color: C.primary, align: 'right' }, 24)
    push(table.columns.map((c, col) => cell(col, c.label, HEAD)), 24)
    if (!i) headerRow = rows.length
    if (table.rows.length === 0) banner(table.empty ?? 'مفيش بيانات', { align: 'center', border: true }, 22)
    for (const r of table.rows) line(table, r)
    if (!i && sheet.freeze && table.rows.length) {
      filter = `<autoFilter ref="A${headerRow}:${columnName(table.columns.length - 1)}${rows.length}"/>`
    }
    if (table.total) line(table, table.total, TOTAL)
  })

  const pane = sheet.freeze
    ? `<pane ySplit="${headerRow}" topLeftCell="A${headerRow + 1}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft"/>` : ''
  const xml =
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' +
    `<sheetViews><sheetView showGridLines="0" rightToLeft="1"${first ? ' tabSelected="1"' : ''} workbookViewId="0">${pane}</sheetView></sheetViews>` +
    '<sheetFormatPr defaultRowHeight="20" customHeight="1"/>' +
    `<cols>${sheet.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` +
    `<sheetData>${rows.join('')}</sheetData>${filter}` +
    `<mergeCells count="${merges.length}">${merges.map(m => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` +
    '<printOptions horizontalCentered="1"/>' +
    '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.6" header="0.3" footer="0.3"/>' +
    `<pageSetup paperSize="9" orientation="${sheet.widths.length > 4 ? 'landscape' : 'portrait'}" fitToWidth="1" fitToHeight="0"/>` +
    '<headerFooter><oddFooter>&amp;C&amp;P / &amp;N</oddFooter></headerFooter></worksheet>'
  return { xml, headerRow }
}

function crc32(bytes: Uint8Array): number {
  let crc = ~0
  for (const b of bytes) {
    crc ^= b
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (crc & 1 ? 0xEDB88320 : 0)
  }
  return ~crc >>> 0
}

/** An .xlsx is a zip of XML files. A month's book is small enough to store as it is. */
function zip(files: [string, string][]): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder()
  const parts: Uint8Array[] = []
  const directory: Uint8Array[] = []
  let offset = 0
  const record = (size: number, fields: [number, number, 2 | 4][]) => {
    const bytes = new Uint8Array(size)
    const view = new DataView(bytes.buffer)
    for (const [at, value, width] of fields) {
      if (width === 2) view.setUint16(at, value, true)
      else view.setUint32(at, value, true)
    }
    return bytes
  }
  for (const [name, text] of files) {
    const path = encoder.encode(name)
    const data = encoder.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${text}`)
    // The same run of fields sits in both headers: version, flags, method, time, date (1/1/1980), crc, sizes, name.
    const shared = (at: number): [number, number, 2 | 4][] => [
      [at, 20, 2], [at + 8, 0x21, 2], [at + 10, crc32(data), 4],
      [at + 14, data.length, 4], [at + 18, data.length, 4], [at + 22, path.length, 2],
    ]
    parts.push(record(30, [[0, 0x04034b50, 4], ...shared(4)]), path, data)
    directory.push(record(46, [[0, 0x02014b50, 4], [4, 20, 2], ...shared(6), [42, offset, 4]]), path)
    offset += 30 + path.length + data.length
  }
  const directorySize = directory.reduce((n, p) => n + p.length, 0)
  const end = record(22, [
    [0, 0x06054b50, 4], [8, files.length, 2], [10, files.length, 2], [12, directorySize, 4], [16, offset, 4],
  ])
  const out = new Uint8Array(offset + directorySize + end.length)
  let at = 0
  for (const p of [...parts, ...directory, end]) { out.set(p, at); at += p.length }
  return out
}

export function buildXlsx(sheets: XlsxSheet[]): Uint8Array<ArrayBuffer> {
  const styles = styleBook()
  const drawn = sheets.map((s, i) => sheetXml(s, styles, i === 0))
  const ooxml = 'application/vnd.openxmlformats-officedocument.spreadsheetml'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const pkg = 'http://schemas.openxmlformats.org/package/2006'
  const printTitles = sheets.flatMap((s, i) => s.freeze
    ? [`<definedName name="_xlnm.Print_Titles" localSheetId="${i}">'${escapeXml(s.name.replace(/'/g, "''"))}'!$${drawn[i].headerRow}:$${drawn[i].headerRow}</definedName>`]
    : [])
  return zip([
    ['[Content_Types].xml',
      `<Types xmlns="${pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      `<Override PartName="/xl/workbook.xml" ContentType="${ooxml}.sheet.main+xml"/>` +
      `<Override PartName="/xl/styles.xml" ContentType="${ooxml}.styles+xml"/>` +
      sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${ooxml}.worksheet+xml"/>`).join('') + '</Types>'],
    ['_rels/.rels',
      `<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml',
      `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${rel}"><bookViews><workbookView/></bookViews><sheets>` +
      sheets.map((s, i) => `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') + '</sheets>' +
      (printTitles.length ? `<definedNames>${printTitles.join('')}</definedNames>` : '') + '</workbook>'],
    ['xl/_rels/workbook.xml.rels',
      `<Relationships xmlns="${pkg}/relationships">` +
      sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${rel}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
      `<Relationship Id="rId${sheets.length + 1}" Type="${rel}/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', styles.xml()],
    ...drawn.map((d, i): [string, string] => [`xl/worksheets/sheet${i + 1}.xml`, d.xml]),
  ])
}

export function downloadXlsx(filename: string, sheets: XlsxSheet[]): void {
  const blob = new Blob([buildXlsx(sheets)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${filename.replace(/[\\/:*?"<>|]/g, '-')}.xlsx`
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Revoking straight away cancels the download on some phones.
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
