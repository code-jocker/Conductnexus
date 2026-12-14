import { Router } from 'express'
import { deflateRawSync } from 'node:zlib'
import { z } from 'zod'
import { authenticate, requirePermission } from '../middleware/auth.js'
import { ok, validate } from '../shared/http.js'
import { asyncHandler } from '../shared/http.js'
import { dashboardFor, incidentAnalytics, conductAnalytics } from '../services/analytics.service.js'
import {
  termReport,
  yearEndReport,
  highRiskReport,
  classReport,
  teacherActivityReport,
  communicationReport,
  toCsv,
  type ReportFilters,
} from '../services/reports.service.js'
import { objectId } from './helpers.js'
import { buildReportPdf, type PdfSection } from '../services/report-export.service.js'

const filtersSchema = z.object({
  termId: objectId.optional(),
  academicYearId: objectId.optional(),
  from: z.string().trim().optional(),
  to: z.string().trim().optional(),
  classId: objectId.optional(),
  streamId: objectId.optional(),
  dormitoryId: objectId.optional(),
})

type ReportKind = 'term' | 'year-end' | 'high-risk' | 'class' | 'teacher-activity' | 'communication'

const REPORTS: Record<
  ReportKind,
  { permission: string; run: (f: ReportFilters) => Promise<unknown> }
> = {
  term: { permission: 'reports.view', run: termReport },
  'year-end': { permission: 'reports.view', run: yearEndReport },
  'high-risk': { permission: 'reports.view', run: highRiskReport },
  class: { permission: 'reports.view', run: classReport },
  'teacher-activity': { permission: 'reports.view', run: teacherActivityReport },
  communication: { permission: 'reports.view', run: communicationReport },
}

function flatten(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  return rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([k, v]) => [k, v && typeof v === 'object' ? JSON.stringify(v) : v]),
    ),
  )
}

function xmlEscape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
}

function excelColumn(index: number): string {
  let value = index + 1
  let label = ''
  while (value > 0) {
    const remainder = (value - 1) % 26
    label = String.fromCharCode(65 + remainder) + label
    value = Math.floor((value - 1) / 26)
  }
  return label
}

function crc32(data: Buffer): number {
  let crc = 0xffffffff
  for (const byte of data) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function zipXmlFiles(files: { name: string; content: string }[]): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let localOffset = 0

  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8')
    const content = Buffer.from(file.content, 'utf8')
    const compressed = deflateRawSync(content)
    const checksum = crc32(content)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(8, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(33, 12)
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(content.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    localParts.push(Buffer.concat([local, name, compressed]))

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0, 8)
    central.writeUInt16LE(8, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(33, 14)
    central.writeUInt32LE(checksum, 16)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(content.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(localOffset, 42)
    centralParts.push(Buffer.concat([central, name]))

    localOffset += local.length + name.length + compressed.length
  }

  const centralDirectory = Buffer.concat(centralParts)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(centralDirectory.length, 12)
  end.writeUInt32LE(localOffset, 16)
  end.writeUInt16LE(0, 20)
  return Buffer.concat([...localParts, centralDirectory, end])
}

function buildReportXlsx(title: string, data: Record<string, unknown>): Buffer {
  const candidate = Object.entries(data).find(
    (entry): entry is [string, Record<string, unknown>[]] =>
      Array.isArray(entry[1]) && entry[1].length > 0 && entry[1].every((row) => row && typeof row === 'object'),
  )
  let rows = candidate ? flatten(candidate[1]) : []
  if (!rows.length) {
    rows = Object.entries(data)
      .filter(([, value]) => value === null || ['string', 'number', 'boolean'].includes(typeof value))
      .map(([metric, value]) => ({ Metric: titleCase(metric), Value: value }))
  }
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))]
  if (!columns.length) columns.push('Message')
  const lastColumn = excelColumn(columns.length - 1)
  const lastRow = rows.length + 3
  const cell = (reference: string, value: unknown, style = 0): string => {
    const styleAttribute = style ? ` s="${style}"` : ''
    if (typeof value === 'number' && Number.isFinite(value)) {
      return `<c r="${reference}"${styleAttribute}><v>${value}</v></c>`
    }
    if (typeof value === 'boolean') {
      return `<c r="${reference}" t="b"${styleAttribute}><v>${value ? 1 : 0}</v></c>`
    }
    const text = value === null || value === undefined ? '' : String(value)
    return `<c r="${reference}" t="inlineStr"${styleAttribute}><is><t xml:space="preserve">${xmlEscape(text)}</t></is></c>`
  }

  const sheetRows = [
    `<row r="1" ht="26" customHeight="1">${cell('A1', title, 1)}</row>`,
    `<row r="2">${cell('A2', `Generated ${new Date().toISOString()}`)}</row>`,
    `<row r="3">${columns.map((column, index) => cell(`${excelColumn(index)}3`, titleCase(column), 1)).join('')}</row>`,
    ...rows.map((row, rowIndex) =>
      `<row r="${rowIndex + 4}">${columns.map((column, columnIndex) => cell(`${excelColumn(columnIndex)}${rowIndex + 4}`, row[column])).join('')}</row>`,
    ),
  ].join('')

  const worksheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <dimension ref="A1:${lastColumn}${lastRow}"/>
  <sheetViews><sheetView workbookViewId="0"><pane ySplit="3" topLeftCell="A4" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
  <cols>${columns.map((_, index) => `<col min="${index + 1}" max="${index + 1}" width="22" customWidth="1"/>`).join('')}</cols>
  <sheetData>${sheetRows}</sheetData>
  <autoFilter ref="A3:${lastColumn}${lastRow}"/>
  <mergeCells count="1"><mergeCell ref="A1:${lastColumn}1"/></mergeCells>
  <pageMargins left="0.25" right="0.25" top="0.5" bottom="0.5" header="0.2" footer="0.2"/>
</worksheet>`

  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2"><font><sz val="11"/><name val="Aptos"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Aptos"/></font></fonts>
  <fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF0B1B33"/><bgColor indexed="64"/></patternFill></fill></fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`

  return zipXmlFiles([
    { name: '[Content_Types].xml', content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>` },
    { name: '_rels/.rels', content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Report" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', content: styles },
    { name: 'xl/worksheets/sheet1.xml', content: worksheet },
  ])
}

const titleCase = (value: string) =>
  value.replace(/[-_]/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase())

/**
 * Turns any report payload into PDF sections without knowing each report's
 * shape: scalar fields become a summary, object fields become key/value blocks,
 * and the first list of objects becomes the table.
 */
function toPdfSections(data: Record<string, unknown>): PdfSection[] {
  const sections: PdfSection[] = []

  const fields: [string, string][] = []
  for (const [key, value] of Object.entries(data)) {
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
      fields.push([titleCase(key), String(value)])
    }
  }
  if (fields.length) sections.push({ heading: 'Summary', fields })

  for (const [key, value] of Object.entries(data)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      sections.push({
        heading: titleCase(key),
        fields: Object.entries(value as Record<string, unknown>)
          .filter(([, v]) => v === null || ['string', 'number', 'boolean'].includes(typeof v))
          .map(([k, v]) => [titleCase(k), String(v)] as [string, string]),
      })
    }
  }

  const table = Object.entries(data).find(
    (entry): entry is [string, Record<string, unknown>[]] =>
      Array.isArray(entry[1]) && entry[1].length > 0 && entry[1].every((row) => row && typeof row === 'object'),
  )
  if (table) {
    const [key, rows] = table
    const columns = Object.keys(rows[0] ?? {})
    sections.push({ heading: titleCase(key), columns, rows })
  }

  return sections
}

export const reportsRouter = Router()
reportsRouter.use(authenticate)

reportsRouter.get(
  '/analytics/dashboard',
  asyncHandler(async (req, res) => {
    ok(res, await dashboardFor(req.auth!))
  }),
)

reportsRouter.get(
  '/analytics/incidents',
  requirePermission('analytics.view'),
  asyncHandler(async (_req, res) => {
    ok(res, await incidentAnalytics())
  }),
)

reportsRouter.get(
  '/analytics/conduct',
  requirePermission('analytics.view'),
  asyncHandler(async (_req, res) => {
    ok(res, await conductAnalytics())
  }),
)

reportsRouter.get(
  '/reports/:kind',
  requirePermission('reports.view'),
  asyncHandler(async (req, res) => {
    const kind = String(req.params.kind) as ReportKind
    const report = REPORTS[kind]
    if (!report) {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: `Unknown report "${kind}"` } })
      return
    }
    const query = filtersSchema.parse(req.query)
    ok(res, await report.run(query as ReportFilters))
  }),
)

reportsRouter.get(
  '/reports/:kind/export',
  requirePermission('reports.export'),
  asyncHandler(async (req, res) => {
    const kind = String(req.params.kind) as ReportKind
    const report = REPORTS[kind]
    if (!report) {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: `Unknown report "${kind}"` } })
      return
    }
    const query = filtersSchema.parse(req.query)
    const data = (await report.run(query as ReportFilters)) as Record<string, unknown>
    const format = String(req.query.format ?? 'csv').toLowerCase()
    const stamp = new Date().toISOString().slice(0, 10)

    if (format === 'pdf') {
      const pdf = await buildReportPdf(`${titleCase(kind)} report`, toPdfSections(data))
      res.setHeader('Content-Type', 'application/pdf')
      res.setHeader('Content-Disposition', `attachment; filename="conductnexus-${kind}-${stamp}.pdf"`)
      res.send(pdf)
      return
    }

    if (format === 'xlsx') {
      const workbook = buildReportXlsx(`ConductNexus ${titleCase(kind)} report`, data)
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      res.setHeader('Content-Disposition', `attachment; filename="conductnexus-${kind}-${stamp}.xlsx"`)
      res.send(workbook)
      return
    }

    if (format !== 'csv') {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: `Unsupported export format "${format}". Use csv, pdf or xlsx.` },
      })
      return
    }

    const rows =
      (data.students as Record<string, unknown>[] | undefined) ??
      (data.classes as Record<string, unknown>[] | undefined) ??
      (data.teachers as Record<string, unknown>[] | undefined) ??
      (data.recent as Record<string, unknown>[] | undefined) ??
      (data.terms as Record<string, unknown>[] | undefined) ??
      (data.classStats as Record<string, unknown>[] | undefined) ??
      (data.offenceBreakdown as Record<string, unknown>[] | undefined) ??
      (data.comparisons as Record<string, unknown>[] | undefined) ??
      []
    const csv = toCsv(flatten(rows))
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader('Content-Disposition', `attachment; filename="conductnexus-${kind}-${stamp}.csv"`)
    res.send(csv)
  }),
)
