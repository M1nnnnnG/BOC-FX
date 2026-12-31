/*
 * CSV and XLSX generation for the collector. All output is produced
 * locally in the browser; this file has no DOM or extension dependencies.
 */
(function (root) {
  'use strict';

  const encoder = new TextEncoder();
  const CRLF = '\r\n';
  const CSV_BOM = '\uFEFF';
  const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

  function csvCell(value) {
    const stringValue = value == null ? '' : String(value);
    if (/[",\r\n]/.test(stringValue)) {
      return `"${stringValue.replace(/"/g, '""')}"`;
    }
    return stringValue;
  }

  function buildCsv(records) {
    const lines = [['日期', '现汇买入价', '中行折算价', '发布时间'].map(csvCell).join(',')];
    for (const record of records || []) {
      lines.push([
        record.date,
        record.forexBuy,
        record.converted,
        record.publishedAt,
      ].map(csvCell).join(','));
    }
    return CSV_BOM + lines.join(CRLF) + CRLF;
  }

  function escapeXml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function inlineStringCell(reference, value, style) {
    const styleAttribute = style ? ` s="${style}"` : '';
    return `<c r="${reference}" t="inlineStr"${styleAttribute}><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
  }

  function valueCell(reference, value) {
    const textValue = value == null ? '' : String(value);
    if (textValue.trim() === '') {
      return inlineStringCell(reference, '', 0);
    }
    if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(textValue.trim())) {
      const numericValue = Number(textValue.trim());
      if (Number.isFinite(numericValue)) {
        return `<c r="${reference}"><v>${String(numericValue)}</v></c>`;
      }
    }
    return inlineStringCell(reference, textValue, 0);
  }

  function columnName(index) {
    let value = index + 1;
    let result = '';
    while (value > 0) {
      const remainder = (value - 1) % 26;
      result = String.fromCharCode(65 + remainder) + result;
      value = Math.floor((value - 1) / 26);
    }
    return result;
  }

  function buildDataSheet(records) {
    const rows = [];
    const headers = ['日期', '现汇买入价', '中行折算价', '发布时间'];
    rows.push(`<row r="1" ht="24" customHeight="1">${headers
      .map((header, index) => inlineStringCell(`${columnName(index)}1`, header, 1))
      .join('')}</row>`);

    (records || []).forEach((record, rowIndex) => {
      const rowNumber = rowIndex + 2;
      rows.push(
        `<row r="${rowNumber}">` +
          inlineStringCell(`A${rowNumber}`, record.date, 0) +
          valueCell(`B${rowNumber}`, record.forexBuy) +
          valueCell(`C${rowNumber}`, record.converted) +
          inlineStringCell(`D${rowNumber}`, record.publishedAt, 0) +
        '</row>',
      );
    });

    const lastRow = Math.max(1, (records || []).length + 1);
    return (
      `${XML_HEADER}\n` +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<sheetViews><sheetView workbookViewId="0">' +
          '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
          '<selection pane="bottomLeft" activeCell="A2" sqref="A2"/>' +
        '</sheetView></sheetViews>' +
        '<cols>' +
          '<col min="1" max="1" width="13" customWidth="1"/>' +
          '<col min="2" max="3" width="15" customWidth="1"/>' +
          '<col min="4" max="4" width="22" customWidth="1"/>' +
        '</cols>' +
        `<sheetData>${rows.join('')}</sheetData>` +
        `<autoFilter ref="A1:D${lastRow}"/>` +
      '</worksheet>'
    );
  }

  function localTimestamp(value) {
    const date = value instanceof Date && !Number.isNaN(value.getTime()) ? value : new Date();
    const pad = (part) => String(part).padStart(2, '0');
    const offsetMinutes = -date.getTimezoneOffset();
    const sign = offsetMinutes >= 0 ? '+' : '-';
    const offsetHours = Math.floor(Math.abs(offsetMinutes) / 60);
    const offsetRemainder = Math.abs(offsetMinutes) % 60;
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
      `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())} ` +
      `UTC${sign}${pad(offsetHours)}:${pad(offsetRemainder)}`;
  }

  function buildNotesSheet(metadata) {
    const info = metadata || {};
    const rows = [
      ['项目', '值'],
      ['币种', info.currencyName || '欧元 (EUR)'],
      ['月份', info.monthLabel || info.month || ''],
      ['采集时间', localTimestamp(info.generatedAt)],
      ['来源', info.sourceUrl || 'https://www.boc.cn/sourcedb/whpjSearch/index.html'],
      ['口径', '按查询日期逐日查询；每个日期取发布时间（pjtime）最晚的一条欧元牌价。'],
      ['字段', '现汇买入价=hmrj2；中行折算价=zhzjj2；发布时间=pjtime；日期=查询日期。'],
      ['成功日期数', String((info.records || []).length)],
      ['无牌价日期', (info.emptyDates || []).join('、') || '无'],
      ['提示', '数值为中国银行页面/接口原始值，未做单位换算；请以中国银行官方发布为准。'],
    ];

    const xmlRows = rows.map((row, rowIndex) => {
      const rowNumber = rowIndex + 1;
      const style = rowIndex === 0 ? 1 : 0;
      return `<row r="${rowNumber}">` +
        inlineStringCell(`A${rowNumber}`, row[0], style) +
        inlineStringCell(`B${rowNumber}`, row[1], style) +
      '</row>';
    }).join('');

    return (
      `${XML_HEADER}\n` +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<sheetViews><sheetView workbookViewId="0">' +
          '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
          '<selection pane="bottomLeft" activeCell="A2" sqref="A2"/>' +
        '</sheetView></sheetViews>' +
        '<cols>' +
          '<col min="1" max="1" width="18" customWidth="1"/>' +
          '<col min="2" max="2" width="92" customWidth="1"/>' +
        '</cols>' +
        `<sheetData>${xmlRows}</sheetData>` +
      '</worksheet>'
    );
  }

  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let value = n;
      for (let bit = 0; bit < 8; bit += 1) {
        value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
      }
      table[n] = value >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function concatBytes(parts) {
    const total = parts.reduce((sum, part) => sum + part.length, 0);
    const result = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
      result.set(part, offset);
      offset += part.length;
    }
    return result;
  }

  function dosDateTime(value) {
    const date = value instanceof Date && !Number.isNaN(value.getTime()) ? value : new Date();
    const year = Math.max(1980, date.getFullYear());
    const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
    const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
    return { dosTime, dosDate };
  }

  /*
   * A deliberately small, dependency-free ZIP writer. XLSX is a ZIP of XML
   * parts; entries are stored (method 0) because the files are only a few KB.
   */
  function buildZip(entries, generatedAt) {
    const localParts = [];
    const centralParts = [];
    const { dosTime, dosDate } = dosDateTime(generatedAt);
    let offset = 0;

    for (const entry of entries) {
      const nameBytes = encoder.encode(entry.name);
      const data = entry.data instanceof Uint8Array ? entry.data : encoder.encode(String(entry.data));
      const checksum = crc32(data);

      const local = new Uint8Array(30 + nameBytes.length);
      const localView = new DataView(local.buffer);
      localView.setUint32(0, 0x04034b50, true);
      localView.setUint16(4, 20, true);
      localView.setUint16(6, 0x0800, true);
      localView.setUint16(8, 0, true);
      localView.setUint16(10, dosTime, true);
      localView.setUint16(12, dosDate, true);
      localView.setUint32(14, checksum, true);
      localView.setUint32(18, data.length, true);
      localView.setUint32(22, data.length, true);
      localView.setUint16(26, nameBytes.length, true);
      localView.setUint16(28, 0, true);
      local.set(nameBytes, 30);
      localParts.push(local, data);

      const central = new Uint8Array(46 + nameBytes.length);
      const centralView = new DataView(central.buffer);
      centralView.setUint32(0, 0x02014b50, true);
      centralView.setUint16(4, 20, true);
      centralView.setUint16(6, 20, true);
      centralView.setUint16(8, 0x0800, true);
      centralView.setUint16(10, 0, true);
      centralView.setUint16(12, dosTime, true);
      centralView.setUint16(14, dosDate, true);
      centralView.setUint32(16, checksum, true);
      centralView.setUint32(20, data.length, true);
      centralView.setUint32(24, data.length, true);
      centralView.setUint16(28, nameBytes.length, true);
      centralView.setUint16(30, 0, true);
      centralView.setUint16(32, 0, true);
      centralView.setUint16(34, 0, true);
      centralView.setUint16(36, 0, true);
      centralView.setUint32(38, 0, true);
      centralView.setUint32(42, offset, true);
      central.set(nameBytes, 46);
      centralParts.push(central);

      offset += local.length + data.length;
    }

    const centralDirectory = concatBytes(centralParts);
    const end = new Uint8Array(22);
    const endView = new DataView(end.buffer);
    endView.setUint32(0, 0x06054b50, true);
    endView.setUint16(4, 0, true);
    endView.setUint16(6, 0, true);
    endView.setUint16(8, entries.length, true);
    endView.setUint16(10, entries.length, true);
    endView.setUint32(12, centralDirectory.length, true);
    endView.setUint32(16, offset, true);
    endView.setUint16(20, 0, true);

    return concatBytes([...localParts, centralDirectory, end]);
  }

  function buildWorkbook() {
    return (
      `${XML_HEADER}\n` +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        '<bookViews><workbookView xWindow="0" yWindow="0" windowWidth="24000" windowHeight="12000"/></bookViews>' +
        '<sheets>' +
          '<sheet name="欧元汇率" sheetId="1" r:id="rId1"/>' +
          '<sheet name="说明" sheetId="2" r:id="rId2"/>' +
        '</sheets>' +
        '<calcPr calcId="0"/>' +
      '</workbook>'
    );
  }

  function buildStyles() {
    return (
      `${XML_HEADER}\n` +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<fonts count="2">' +
          '<font><sz val="11"/><name val="Calibri"/><family val="2"/></font>' +
          '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font>' +
        '</fonts>' +
        '<fills count="3">' +
          '<fill><patternFill patternType="none"/></fill>' +
          '<fill><patternFill patternType="gray125"/></fill>' +
          '<fill><patternFill patternType="solid"><fgColor rgb="FFB51E23"/><bgColor indexed="64"/></patternFill></fill>' +
        '</fills>' +
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
        '<cellXfs count="2">' +
          '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
          '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1">' +
            '<alignment vertical="center"/>' +
          '</xf>' +
        '</cellXfs>' +
        '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      '</styleSheet>'
    );
  }

  function buildXlsx(records, metadata) {
    const info = metadata || {};
    const generatedAt = info.generatedAt instanceof Date ? info.generatedAt : new Date();

    const contentTypes = `${XML_HEADER}\n` +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '</Types>';

    const rootRels = `${XML_HEADER}\n` +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>';

    const workbookRels = `${XML_HEADER}\n` +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>' +
        '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '</Relationships>';

    return buildZip([
      { name: '[Content_Types].xml', data: contentTypes },
      { name: '_rels/.rels', data: rootRels },
      { name: 'xl/workbook.xml', data: buildWorkbook() },
      { name: 'xl/_rels/workbook.xml.rels', data: workbookRels },
      { name: 'xl/styles.xml', data: buildStyles() },
      { name: 'xl/worksheets/sheet1.xml', data: buildDataSheet(records) },
      { name: 'xl/worksheets/sheet2.xml', data: buildNotesSheet({ ...info, records }) },
    ], generatedAt);
  }

  function fileStem(month, prefix) {
    const safeMonth = /^\d{4}-\d{2}$/.test(month || '') ? month : 'export';
    return `${prefix || 'BOC_EUR'}_${safeMonth}`;
  }

  const api = {
    CSV_BOM,
    buildCsv,
    buildXlsx,
    fileStem,
    localTimestamp,
  };

  root.BocFxExporters = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
