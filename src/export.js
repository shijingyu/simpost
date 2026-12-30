import { zipSync, strToU8 } from 'fflate'

const labels = { id: '编号', deviceId: '设备', sim: 'SIM', sender: '发送方', receivedAt: '接收时间',
  category: '分类', content: '正文', balance: '余额（元）', dataMB: '流量（MB）', courier: '快递',
  pickupCode: '取件码', risk: '风险', isRead: '已读', starred: '收藏' }

function table(rows) {
  return [Object.values(labels), ...rows.map(row => Object.keys(labels).map(field =>
    field === 'receivedAt' ? new Date(row[field]).toLocaleString('sv-SE') : String(row[field] ?? '')))]
}
function quote(s) {
  const prefix = /^\s*[=+@\-＝＋＠－\t\r\n]/u.test(s) ? "'" : ''
  return `"${prefix}${s.replaceAll('"', '""')}"`
}
export const csv = rows => '\uFEFF' + table(rows).map(r => r.map(quote).join(',')).join('\r\n') + '\r\n'

// Single worksheet, explicitly typed as text (no formulas, hyperlinks or external references).
const xml = s => s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
export function xlsx(rows) {
  const ns = 'http://schemas.openxmlformats.org', rel = `${ns}/officeDocument/2006/relationships`
  const main = `${ns}/spreadsheetml/2006/main`
  const relations = (type, target) => strToU8(`<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/${type}" Target="${target}"/></Relationships>`)
  const sheet = table(rows).map((r, i) => `<row r="${i + 1}">${r.map((s, j) =>
    `<c r="${String.fromCharCode(65 + j)}${i + 1}" t="inlineStr"><is><t xml:space="preserve">${xml(s)}</t></is></c>`).join('')}</row>`).join('')
  return zipSync({
    '[Content_Types].xml': strToU8(`<Types xmlns="${ns}/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`),
    '_rels/.rels': relations('officeDocument', 'xl/workbook.xml'),
    'xl/workbook.xml': strToU8(`<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="短信" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': relations('worksheet', 'worksheets/sheet1.xml'),
    'xl/worksheets/sheet1.xml': strToU8(`<worksheet xmlns="${main}"><cols><col min="1" max="14" width="20" customWidth="1"/><col min="7" max="7" width="65" customWidth="1"/></cols><sheetData>${sheet}</sheetData></worksheet>`),
  }, { level: 1 })
}
