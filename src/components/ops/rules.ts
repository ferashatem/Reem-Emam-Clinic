import { parseAmount, parseNumber } from '../../utils/validators'

/**
 * The same checks the services make, phrased for react-hook-form, so a mistake
 * shows under its own field instead of in a toast after saving.
 */
export const numberRule = (
  label: string, opts: { min?: number; max?: number; integer?: boolean; optional?: boolean } = {}
) => (raw: string | undefined): true | string => {
  if (opts.optional && !raw?.trim()) return true
  const r = parseNumber(raw, { label, ...opts })
  return r.ok || r.error
}

export const amountRule = (label: string, optional = false) => (raw: string | undefined): true | string => {
  if (optional && !raw?.trim()) return true
  const r = parseAmount(raw, label)
  return r.ok || r.error
}

export const nameRule = (message: string) => (raw: string | undefined): true | string =>
  (raw ?? '').trim().length >= 2 || message

/** Counters run to millions — grouped, or nobody can read them. */
export const count = (n: number) => n.toLocaleString('ar-EG-u-nu-latn')
