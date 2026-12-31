/*
 * Pure data helpers shared by the collector and its tests.
 * No DOM, Chrome API, or network access belongs in this file.
 */
(function (root) {
  'use strict';

  const CURRENCY_NAME = '欧元';
  const CURRENCY_CODE = 'EUR';
  const MONTH_KEY_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

  function pad2(value) {
    return String(value).padStart(2, '0');
  }

  function isMonthKey(value) {
    return typeof value === 'string' && MONTH_KEY_RE.test(value);
  }

  function monthKeyFromDate(date) {
    const value = date instanceof Date ? date : new Date();
    return `${value.getFullYear()}-${pad2(value.getMonth() + 1)}`;
  }

  function previousMonthKey(date) {
    const value = date instanceof Date ? date : new Date();
    const previous = new Date(value.getFullYear(), value.getMonth() - 1, 1);
    return `${previous.getFullYear()}-${pad2(previous.getMonth() + 1)}`;
  }

  function monthLabel(monthKey) {
    const match = MONTH_KEY_RE.exec(monthKey || '');
    if (!match) return '';
    return `${Number(match[1])}年${Number(match[2])}月`;
  }

  function daysInMonth(monthKey) {
    const match = MONTH_KEY_RE.exec(monthKey || '');
    if (!match) throw new TypeError(`Invalid month key: ${monthKey}`);
    const year = Number(match[1]);
    const month = Number(match[2]);
    return new Date(Date.UTC(year, month, 0)).getUTCDate();
  }

  function allDays(monthKey) {
    const count = daysInMonth(monthKey);
    const match = MONTH_KEY_RE.exec(monthKey);
    const result = [];
    for (let day = 1; day <= count; day += 1) {
      result.push(`${match[1]}-${match[2]}-${pad2(day)}`);
    }
    return result;
  }

  function theDayAfter(dateString) {
    if (typeof dateString !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateString)) {
      throw new TypeError(`Invalid date: ${dateString}`);
    }
    const [year, month, day] = dateString.split('-').map(Number);
    const value = new Date(Date.UTC(year, month - 1, day + 1));
    return `${value.getUTCFullYear()}-${pad2(value.getUTCMonth() + 1)}-${pad2(value.getUTCDate())}`;
  }

  /*
   * BOC publishes pjtime as a local calendar timestamp such as
   * "2026-11-30 16:30:00". The API is date-filtered, but the fallback
   * handles a bare clock value if the shape ever changes.
   */
  function parseDateTime(value, fallbackDate) {
    const text = value == null ? '' : String(value).trim();
    if (!text) return null;

    let match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(text);
    if (match) {
      const timestamp = Date.UTC(
        Number(match[1]),
        Number(match[2]) - 1,
        Number(match[3]),
        Number(match[4] || 0),
        Number(match[5] || 0),
        Number(match[6] || 0),
      );
      return Number.isFinite(timestamp) ? timestamp : null;
    }

    match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(text);
    if (match && /^\d{4}-\d{2}-\d{2}$/.test(fallbackDate || '')) {
      const [year, month, day] = fallbackDate.split('-').map(Number);
      const timestamp = Date.UTC(
        year,
        month - 1,
        day,
        Number(match[1]),
        Number(match[2]),
        Number(match[3] || 0),
      );
      return Number.isFinite(timestamp) ? timestamp : null;
    }

    return null;
  }

  function text(value) {
    return value == null ? '' : String(value).trim();
  }

  function firstPresent(row, keys) {
    for (const key of keys) {
      if (row[key] != null && String(row[key]).trim() !== '') return row[key];
    }
    return '';
  }

  function currencyOf(row) {
    return text(firstPresent(row, ['cname_hbmc', 'cname_hbm', 'cname', 'currency']));
  }

  function isEuro(currencyName) {
    return /欧元|EUR/i.test(currencyName);
  }

  /*
   * The query already asks the bank for 欧元, but the currency name is
   * checked as a guard against a changed or unfiltered response. If the
   * response has no currency-name column at all, all rows are candidates.
   */
  function pickLatestEuro(rows, queryDate) {
    if (!Array.isArray(rows) || rows.length === 0) return null;

    const candidates = rows
      .map((row, index) => ({ row, index }))
      .filter(({ row }) => row && typeof row === 'object');

    const hasCurrencyNames = candidates.some(({ row }) => currencyOf(row) !== '');
    const matching = hasCurrencyNames
      ? candidates.filter(({ row }) => isEuro(currencyOf(row)))
      : candidates;

    if (matching.length === 0) return null;

    let latest = matching[0];
    let latestTimestamp = parseDateTime(
      text(firstPresent(latest.row, ['pjtime', 'pj_time', 'pubtime'])),
      queryDate,
    );

    for (let i = 1; i < matching.length; i += 1) {
      const current = matching[i];
      const timestamp = parseDateTime(
        text(firstPresent(current.row, ['pjtime', 'pj_time', 'pubtime'])),
        queryDate,
      );
      if (timestamp != null && (latestTimestamp == null || timestamp > latestTimestamp)) {
        latest = current;
        latestTimestamp = timestamp;
      }
    }

    return {
      date: queryDate,
      currencyName: currencyOf(latest.row) || CURRENCY_NAME,
      forexBuy: text(firstPresent(latest.row, ['hmrj2', 'hmrj'])),
      converted: text(firstPresent(latest.row, ['zhzjj2', 'zhzjj'])),
      publishedAt: text(firstPresent(latest.row, ['pjtime', 'pj_time', 'pubtime'])),
    };
  }

  function normalizeRecord(record) {
    if (!record || typeof record !== 'object') return null;
    const date = text(record.date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    return {
      date,
      currencyName: text(record.currencyName) || CURRENCY_NAME,
      forexBuy: text(record.forexBuy),
      converted: text(record.converted),
      publishedAt: text(record.publishedAt),
    };
  }

  function sortRecords(records) {
    return records
      .map(normalizeRecord)
      .filter(Boolean)
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  function mergeRecord(records, record) {
    const normalized = normalizeRecord(record);
    if (!normalized) return sortRecords(records || []);
    const byDate = new Map();
    for (const existing of sortRecords(records || [])) byDate.set(existing.date, existing);
    byDate.set(normalized.date, normalized);
    return sortRecords([...byDate.values()]);
  }

  const api = {
    CURRENCY_NAME,
    CURRENCY_CODE,
    pad2,
    isMonthKey,
    monthKeyFromDate,
    previousMonthKey,
    monthLabel,
    daysInMonth,
    allDays,
    theDayAfter,
    parseDateTime,
    pickLatestEuro,
    normalizeRecord,
    sortRecords,
    mergeRecord,
  };

  root.BocFxLogic = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
