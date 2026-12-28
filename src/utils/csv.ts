export type CsvCell = string | number

/**
 * Excel runs a cell that starts with one of these as a formula, and names and
 * notes come from outside (the public booking form). A leading apostrophe makes
 * it plain text. Real numbers are left alone, so a negative stays a number.
 */
const FORMULA_START = /^\s*[=+\-@＝＋－＠]|^[\t\r\n]/

function cell(value: CsvCell | null | undefined): string {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
  const raw = String(value ?? '')
  const text = FORMULA_START.test(raw) ? `'${raw}` : raw
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function toCsv(headers: string[], rows: CsvCell[][]): string {
  return [headers, ...rows].map(row => row.map(cell).join(',')).join('\r\n')
}

/** The BOM is what makes Excel read the Arabic as UTF-8. */
export function downloadCsv(filename: string, headers: string[], rows: CsvCell[][]): void {
  const blob = new Blob(['\uFEFF', toCsv(headers, rows)], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename.endsWith('.csv') ? filename : `${filename}.csv`
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Revoking straight away cancels the download on some phones.
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
