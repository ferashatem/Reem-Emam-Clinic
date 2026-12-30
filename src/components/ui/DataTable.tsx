import { Fragment, useMemo, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import Box from '@mui/material/Box'
import Paper from '@mui/material/Paper'
import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import TableCell from '@mui/material/TableCell'
import TableContainer from '@mui/material/TableContainer'
import TableHead from '@mui/material/TableHead'
import TableRow from '@mui/material/TableRow'
import TableSortLabel from '@mui/material/TableSortLabel'
import TablePagination from '@mui/material/TablePagination'
import Skeleton from '@mui/material/Skeleton'
import { C } from '../../theme'
import ExpandMoreRounded from '@mui/icons-material/ExpandMoreRounded'
import IconButton from '@mui/material/IconButton'

/** One column of the table. `render` draws the cell; `sortValue` orders it. */
export interface Column<T> {
  id: string
  label: string
  render: (row: T) => ReactNode
  /** Return a string or number to make the column sortable. */
  sortValue?: (row: T) => string | number
  /** Where the text sits on screen. */
  align?: 'right' | 'left' | 'center'
  width?: number | string
  /** Drop the column on narrow screens so the important ones stay readable. */
  hideBelow?: 'sm' | 'md' | 'lg'
}

interface Props<T> {
  columns: Column<T>[]
  rows: T[]
  getRowId: (row: T) => string
  loading?: boolean
  /** Shown in place of the rows when there are none. */
  empty?: ReactNode
  /** Column to sort by on first render. */
  defaultSort?: { id: string; dir: 'asc' | 'desc' }
  onRowClick?: (row: T) => void
  /** `auto` keeps the footer away until there is a second page — for small tables inside a card. */
  paginated?: boolean | 'auto'
  rowsPerPageOptions?: number[]
  /** Tints a whole row — a booking that still owes money, say. */
  rowSx?: (row: T) => object | undefined
  /** Goes back to the first page whenever it changes: the search and filters in use. */
  resetKey?: string
  /** Opens the page holding this row, and again whenever it names another. */
  focusId?: string | null
  /** What a row opens to underneath itself. */
  renderDetail?: (row: T) => ReactNode
  /** The row that starts out open. */
  openId?: string
  /**
   * Narrowest the columns can stand side by side. A phone is narrower, so there
   * each row becomes a card; 0 is for a table slim enough to stay one anywhere.
   */
  minWidth?: number
  /** No frame of its own — it already sits in one. */
  flush?: boolean
  /**
   * Filters and tabs, drawn inside the table's own frame. Keeping them here
   * rather than loose above the table is what stops a page turning into three
   * stacked bars of chrome before the reader reaches a single row.
   */
  header?: ReactNode
}

/**
 * Set inline: the right-to-left style plugin swaps `right` for `left` in `sx`,
 * and a logical `start` would send a left-to-right phone number the other way.
 */
const alignOf = (col: { align?: 'right' | 'left' | 'center' }) => ({ textAlign: col.align ?? 'right' })

const hideAt = {
  sm: { display: { xs: 'none', sm: 'table-cell' } },
  md: { display: { xs: 'none', md: 'table-cell' } },
  lg: { display: { xs: 'none', lg: 'table-cell' } },
} as const

/** Rows as cards, below the `sm` breakpoint. */
const stacked = {
  '@media (max-width: 599.95px)': {
    minWidth: 0,
    '& thead': { display: 'none' },
    '&, & tbody': { display: 'block', width: '100%' },
    '& tr': { display: 'flex', flexWrap: 'wrap', alignItems: 'center', py: 1, borderBottom: `1px solid ${C.primarySoft}` },
    '& tr[data-open]': { borderBottom: 0 },
    '& tbody tr:last-of-type': { borderBottom: 0 },
    '& td': { border: 0, py: 0.5, maxWidth: '100%' },
    '& td[colspan]': { width: '100%' },
    '& td:empty': { display: 'none' },
  },
}

/**
 * The one table every list in the dashboard is built from.
 *
 * Sorting, pages instead of a long scroll, and a single place to fix
 * whatever turns out to be wrong with all of them. Columns can drop out on a
 * phone rather than forcing a sideways scroll through eight of them.
 */
export default function DataTable<T>({
  columns,
  rows,
  getRowId,
  loading = false,
  empty,
  defaultSort,
  onRowClick,
  paginated = true,
  rowsPerPageOptions = [10, 25, 50],
  rowSx,
  resetKey,
  focusId,
  renderDetail,
  openId,
  minWidth = 560,
  flush = false,
  header,
}: Props<T>) {
  const [sort, setSort] = useState(defaultSort ?? null)
  const [page, setPage] = useState(0)
  const [perPage, setPerPage] = useState(rowsPerPageOptions[0])
  const [opened, setOpened] = useState<string | null>(openId ?? null)
  const [shownKey, setShownKey] = useState(resetKey)
  const [focused, setFocused] = useState<string | null>(null)

  const sorted = useMemo(() => {
    const col = sort && columns.find(c => c.id === sort.id)
    if (!col?.sortValue) return rows
    const dir = sort?.dir === 'desc' ? -1 : 1
    // A copy: the caller's array is its own business.
    return [...rows].sort((a, b) => {
      const x = col.sortValue!(a)
      const y = col.sortValue!(b)
      if (typeof x === 'number' && typeof y === 'number') return (x - y) * dir
      return String(x).localeCompare(String(y), 'ar') * dir
    })
  }, [rows, sort, columns])

  if (resetKey !== shownKey) {
    setShownKey(resetKey)
    setPage(0)
  }
  if (focusId && focusId !== focused) {
    const at = sorted.findIndex(r => getRowId(r) === focusId)
    if (at >= 0) {
      setFocused(focusId)
      setPage(Math.floor(at / perPage))
    }
  }

  // A filter can empty the page you were on, so the view falls back to the last
  // page that still has rows rather than showing a blank table.
  const pageCount = Math.max(1, Math.ceil(sorted.length / perPage))
  const safePage = Math.min(page, pageCount - 1)
  const visible = paginated
    ? sorted.slice(safePage * perPage, safePage * perPage + perPage)
    : sorted

  function toggleSort(id: string) {
    setSort(s => (s?.id === id
      ? { id, dir: s.dir === 'asc' ? 'desc' : 'asc' }
      : { id, dir: 'asc' }))
    setPage(0)
  }

  const clickable = !!onRowClick || !!renderDetail
  const span = columns.length + (renderDetail ? 1 : 0)
  const footer = !loading && sorted.length > 0 &&
    (paginated === 'auto' ? sorted.length > rowsPerPageOptions[0] : paginated)

  function activate(row: T) {
    if (onRowClick) onRowClick(row)
    else setOpened(o => (o === getRowId(row) ? null : getRowId(row)))
  }
  /** A button or a link in the row — or a menu it opened — does its own job only. */
  function clicked(e: MouseEvent, row: T) {
    const el = e.target as Element
    if (e.currentTarget.contains(el) && !el.closest('a, button')) activate(row)
  }
  function pressed(e: KeyboardEvent, row: T) {
    if (e.key === 'Enter' && e.target === e.currentTarget) activate(row)
  }

  return (
    <Paper
      variant="outlined"
      dir="rtl"
      sx={{
        overflow: 'hidden',
        borderColor: C.primarySoft,
        bgcolor: '#fff',
        ...(flush ? { border: 0, borderRadius: 0 } : null),
      }}
    >
      {header}

      <TableContainer>
        <Table size="small" sx={{ minWidth, ...(minWidth > 0 ? stacked : null) }}>
          <TableHead>
            <TableRow>
              {columns.map(col => (
                <TableCell
                  key={col.id}
                  style={alignOf(col)}
                  sx={{ width: col.width, ...(col.hideBelow ? hideAt[col.hideBelow] : null) }}
                  sortDirection={sort?.id === col.id ? sort.dir : false}
                >
                  {col.sortValue ? (
                    <TableSortLabel
                      active={sort?.id === col.id}
                      direction={sort?.id === col.id ? sort.dir : 'asc'}
                      onClick={() => toggleSort(col.id)}
                    >
                      {col.label}
                    </TableSortLabel>
                  ) : col.label}
                </TableCell>
              ))}
              {renderDetail && <TableCell sx={{ width: 48 }} aria-label="التفاصيل" />}
            </TableRow>
          </TableHead>

          <TableBody>
            {loading ? (
              // Rows in outline, so the page doesn't jump when the data lands
              Array.from({ length: 5 }).map((_, i) => (
                <TableRow key={i}>
                  {columns.map(col => (
                    <TableCell
                      key={col.id}
                      sx={col.hideBelow ? hideAt[col.hideBelow] : undefined}
                    >
                      <Skeleton variant="text" height={22} />
                    </TableCell>
                  ))}
                </TableRow>
              ))
            ) : visible.length === 0 ? (
              <TableRow>
                <TableCell colSpan={span} sx={{ border: 0, p: 0 }}>
                  {empty ?? (
                    <Box sx={{ py: 7, textAlign: 'center', color: 'text.secondary' }}>
                      مفيش نتايج
                    </Box>
                  )}
                </TableCell>
              </TableRow>
            ) : (
              visible.map(row => { const id = getRowId(row); const open = opened === id; return (
                <Fragment key={id}>
                <TableRow
                  hover
                  data-open={renderDetail && open ? '' : undefined}
                  tabIndex={clickable ? 0 : undefined}
                  onClick={clickable ? e => clicked(e, row) : undefined}
                  onKeyDown={clickable ? e => pressed(e, row) : undefined}
                  sx={{
                    cursor: clickable ? 'pointer' : 'default',
                    ...(renderDetail && open ? { '& > td': { borderBottom: 0 } } : null),
                    ...rowSx?.(row),
                  }}
                >
                  {columns.map(col => (
                    <TableCell
                      key={col.id}
                      style={alignOf(col)}
                      sx={{ py: 1.25, ...(col.hideBelow ? hideAt[col.hideBelow] : null) }}
                    >
                      {col.render(row)}
                    </TableCell>
                  ))}
                  {renderDetail && (
                    <TableCell sx={{ py: 0.5 }}>
                      <IconButton
                        size="small" aria-expanded={open} aria-label={open ? 'إخفاء التفاصيل' : 'عرض التفاصيل'}
                        onClick={() => setOpened(open ? null : id)}
                      >
                        <ExpandMoreRounded sx={{ transform: open ? 'rotate(180deg)' : 'none' }} />
                      </IconButton>
                    </TableCell>
                  )}
                </TableRow>
                {renderDetail && open && (
                  <TableRow>
                    <TableCell colSpan={span} style={{ textAlign: 'right' }} sx={{ pt: 0, pb: 2 }}>{renderDetail(row)}</TableCell>
                  </TableRow>
                )}
                </Fragment>
              ) })
            )}
          </TableBody>
        </Table>
      </TableContainer>

      {footer && (
        <TablePagination
          component="div"
          count={sorted.length}
          page={safePage}
          onPageChange={(_, p) => setPage(p)}
          rowsPerPage={perPage}
          onRowsPerPageChange={e => { setPerPage(Number(e.target.value)); setPage(0) }}
          rowsPerPageOptions={rowsPerPageOptions}
          showFirstButton={pageCount > 2}
          showLastButton={pageCount > 2}
          getItemAriaLabel={type => ({ first: 'أول صفحة', last: 'آخر صفحة', next: 'الصفحة اللي بعدها', previous: 'الصفحة اللي قبلها' })[type]}
          labelRowsPerPage="عدد الصفوف"
          labelDisplayedRows={({ from, to, count }) => `\u2066${from}–${to}\u2069 من ${count}${pageCount > 1 ? ` · صفحة ${safePage + 1} من ${pageCount}` : ''}`}
          sx={{ borderTop: `1px solid ${C.primarySoft}` }}
        />
      )}
    </Paper>
  )
}
