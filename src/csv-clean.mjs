const CANDIDATE_DELIMITERS = [",", "\t", ";", "|"];

const MONTH_MAP = Object.freeze({
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
});

function isValidYmd(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1000 || year > 2999 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function formatYmd(year, month, day) {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function normalizeDateString(raw, preferDayFirst = false) {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s || s.length < 6 || s.length > 40) return null;

  // YYYY-MM-DD or YYYY/MM/DD or YYYY.MM.DD (optionally with time)
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s]\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const da = Number(m[3]);
    return isValidYmd(y, mo, da) ? formatYmd(y, mo, da) : null;
  }

  // MM/DD/YYYY or DD/MM/YYYY or MM-DD-YYYY
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (m) {
    const p1 = Number(m[1]);
    const p2 = Number(m[2]);
    const y = Number(m[3]);
    let mo;
    let da;
    if (p1 > 12 && p2 <= 12) {
      da = p1;
      mo = p2;
    } else if (p2 > 12 && p1 <= 12) {
      mo = p1;
      da = p2;
    } else if (preferDayFirst) {
      da = p1;
      mo = p2;
    } else {
      mo = p1;
      da = p2;
    }
    return isValidYmd(y, mo, da) ? formatYmd(y, mo, da) : null;
  }

  // DD-Mon-YYYY or DD Mon YYYY
  m = s.match(/^(\d{1,2})[\s-]+([A-Za-z]{3,9})[\s,-]+(\d{4})$/);
  if (m) {
    const da = Number(m[1]);
    const mo = MONTH_MAP[m[2].toLowerCase()];
    const y = Number(m[3]);
    return mo && isValidYmd(y, mo, da) ? formatYmd(y, mo, da) : null;
  }

  // Mon DD, YYYY or Month DD YYYY
  m = s.match(/^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})$/);
  if (m) {
    const mo = MONTH_MAP[m[1].toLowerCase()];
    const da = Number(m[2]);
    const y = Number(m[3]);
    return mo && isValidYmd(y, mo, da) ? formatYmd(y, mo, da) : null;
  }

  return null;
}

export function parseCurrencyOrNumber(raw) {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s) return null;

  // Accounting negative currency: ($1,234.50) or (€120.00)
  let accountingNeg = false;
  let inner = s;
  if (inner.startsWith("(") && inner.endsWith(")")) {
    accountingNeg = true;
    inner = inner.slice(1, -1).trim();
  }

  // Match currency-prefixed or suffixed numbers (e.g. $1,234.50, -$45.20, USD 1,200.00, 120.50 USD, €2,500.75)
  const currencyMatch = inner.match(
    /^([+-])?\s*(?:(USD|EUR|GBP|JPY|CAD|AUD|CHF|CNY|RMB|USDC|USDT)\s*|([$€£¥₹]))\s*([+-])?\s*(\d{1,3}(?:,\d{3})*(?:\.\d+)?|\d+(?:\.\d+)?)$/i
  );
  if (currencyMatch) {
    const sign = accountingNeg || currencyMatch[1] === "-" || currencyMatch[4] === "-" ? -1 : 1;
    const numeric = Number(currencyMatch[5].replace(/,/g, ""));
    if (Number.isFinite(numeric)) {
      return { value: sign * numeric, wasCurrency: true };
    }
  }

  const suffixCurrencyMatch = inner.match(
    /^([+-])?\s*(\d{1,3}(?:,\d{3})*(?:\.\d+)?|\d+(?:\.\d+)?)\s*(USD|EUR|GBP|JPY|CAD|AUD|CHF|CNY|RMB|USDC|USDT|[$€£¥₹])$/i
  );
  if (suffixCurrencyMatch) {
    const sign = accountingNeg || suffixCurrencyMatch[1] === "-" ? -1 : 1;
    const numeric = Number(suffixCurrencyMatch[2].replace(/,/g, ""));
    if (Number.isFinite(numeric)) {
      return { value: sign * numeric, wasCurrency: true };
    }
  }

  if (accountingNeg) {
    // Plain accounting negative like (1,234.50)
    if (/^\d{1,3}(?:,\d{3})*(?:\.\d+)?$|^\d+(?:\.\d+)?$/.test(inner)) {
      const numeric = Number(inner.replace(/,/g, ""));
      if (Number.isFinite(numeric)) {
        return { value: -numeric, wasCurrency: true };
      }
    }
    return null;
  }

  // Comma-grouped plain number like 1,234,567 or -12,345.67
  if (/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(s)) {
    const numeric = Number(s.replace(/,/g, ""));
    if (Number.isFinite(numeric) && Math.abs(numeric) <= Number.MAX_SAFE_INTEGER) {
      return { value: numeric, wasCurrency: true };
    }
  }

  // Plain integer or decimal (preserve leading-zero strings like "00123" / ZIP codes and huge IDs)
  if (/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(s)) {
    const digitsOnly = s.replace(/^[+-]/, "").replace(/\..*$/, "");
    if (!s.includes(".") && digitsOnly.length > 15) {
      return null;
    }
    const numeric = Number(s);
    if (Number.isFinite(numeric)) {
      return { value: numeric, wasCurrency: false };
    }
  }

  return null;
}

export function detectDelimiter(text) {
  const sampleLines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 25);

  if (sampleLines.length === 0) return ",";

  let bestDelim = ",";
  let bestScore = -1;

  for (const delim of CANDIDATE_DELIMITERS) {
    const counts = sampleLines.map((line) => {
      let inQuotes = false;
      let count = 0;
      for (let i = 0; i < line.length; i += 1) {
        const ch = line[i];
        if (ch === '"') {
          if (inQuotes && line[i + 1] === '"') {
            i += 1;
          } else {
            inQuotes = !inQuotes;
          }
        } else if (!inQuotes && ch === delim) {
          count += 1;
        }
      }
      return count;
    });

    const nonZero = counts.filter((c) => c > 0);
    if (nonZero.length === 0) continue;

    const mean = counts.reduce((a, b) => a + b, 0) / counts.length;
    const variance = counts.reduce((acc, c) => acc + (c - mean) ** 2, 0) / counts.length;
    const coverage = nonZero.length / counts.length;
    const consistencyBonus = 1 / (1 + variance);
    const score = coverage * 100 + consistencyBonus * 50 + Math.min(mean, 20);

    if (score > bestScore) {
      bestScore = score;
      bestDelim = delim;
    }
  }

  return bestDelim;
}

/**
 * Resilient CSV/TSV parser that repairs common broken-quote corruption,
 * whitespace around quoted cells, and unclosed trailing quotes.
 */
export function parseMessyCsv(text, delimiter) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  let fieldStarted = false;
  let repairedQuotes = 0;

  const len = text.length;
  let i = 0;

  while (i < len) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        const next = text[i + 1];
        if (next === '"') {
          field += '"';
          i += 2;
          continue;
        }

        // Look ahead past spaces/tabs to see if a valid delimiter, newline, or EOF follows
        let j = i + 1;
        while (j < len && (text[j] === " " || (delimiter !== "\t" && text[j] === "\t"))) {
          j += 1;
        }

        if (j >= len || text[j] === delimiter || text[j] === "\n") {
          inQuotes = false;
          if (j > i + 1) {
            repairedQuotes += 1;
          }
          i = j;
          continue;
        }

        // Unescaped internal quote inside a quoted field: repair by preserving as literal quote
        field += '"';
        repairedQuotes += 1;
        i += 1;
        continue;
      }

      field += ch;
      i += 1;
      continue;
    }

    // Outside quotes
    if (!fieldStarted && ch === '"') {
      inQuotes = true;
      fieldStarted = true;
      i += 1;
      continue;
    }

    // Leading spaces before opening quote: e.g. `Alice, "$1,234.50"`
    if (!fieldStarted && (ch === " " || (delimiter !== "\t" && ch === "\t"))) {
      let j = i;
      while (j < len && (text[j] === " " || (delimiter !== "\t" && text[j] === "\t"))) {
        j += 1;
      }
      if (j < len && text[j] === '"') {
        inQuotes = true;
        fieldStarted = true;
        i = j + 1;
        continue;
      }
    }

    if (ch === delimiter) {
      row.push(field);
      field = "";
      fieldStarted = false;
      i += 1;
      continue;
    }

    if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      fieldStarted = false;
      i += 1;
      continue;
    }

    field += ch;
    fieldStarted = true;
    i += 1;
  }

  if (inQuotes) {
    repairedQuotes += 1;
  }

  if (fieldStarted || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return { rows, repairedQuotes };
}

function cleanCellWhitespace(val) {
  return String(val ?? "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\u00A0/g, " ")
    .replace(/[ \t]+/g, " ")
    .trim();
}

function normalizeHeaders(rawHeaders, maxCols) {
  const seen = new Map();
  const cols = [];
  const total = Math.max(rawHeaders.length, maxCols);

  for (let i = 0; i < total; i += 1) {
    const raw = cleanCellWhitespace(rawHeaders[i] ?? "");
    const base = raw || `column_${i + 1}`;
    const count = seen.get(base) || 0;
    seen.set(base, count + 1);
    cols.push(count === 0 ? base : `${base}_${count + 1}`);
  }

  return cols;
}

function escapeCsvCell(value) {
  if (value === null || value === undefined) return "";
  const str = String(value);
  if (str.includes(",") || str.includes('"') || str.includes("\n") || str.includes("\r")) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function serializeCsv(columns, rows) {
  const lines = [columns.map(escapeCsvCell).join(",")];
  for (const row of rows) {
    lines.push(columns.map((col) => escapeCsvCell(row[col])).join(","));
  }
  return lines.join("\n");
}

function inferColumnSchema(columns, rows) {
  const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  const urlRe = /^https?:\/\/[^\s/$.?#].[^\s]*$/i;
  const isoDateRe = /^\d{4}-\d{2}-\d{2}$/;

  return columns.map((name) => {
    let nullCount = 0;
    const nonNullValues = [];
    const uniqueSet = new Set();

    for (const row of rows) {
      const val = row[name];
      if (val === null || val === undefined || val === "") {
        nullCount += 1;
      } else {
        nonNullValues.push(val);
        uniqueSet.add(String(val));
      }
    }

    let type = "null";
    let min;
    let max;

    if (nonNullValues.length > 0) {
      const types = new Set();
      for (const v of nonNullValues) {
        if (typeof v === "boolean") {
          types.add("boolean");
        } else if (typeof v === "number") {
          types.add(Number.isInteger(v) ? "integer" : "number");
        } else if (typeof v === "string") {
          if (isoDateRe.test(v)) types.add("date");
          else if (emailRe.test(v)) types.add("email");
          else if (urlRe.test(v)) types.add("url");
          else types.add("string");
        } else {
          types.add("string");
        }
      }

      if (types.size === 1) {
        type = [...types][0];
      } else if (types.size === 2 && types.has("integer") && types.has("number")) {
        type = "number";
      } else {
        type = "string";
      }

      if (type === "integer" || type === "number") {
        const nums = nonNullValues.map(Number);
        min = Math.min(...nums);
        max = Math.max(...nums);
      } else if (type === "date") {
        const sorted = [...nonNullValues].sort();
        min = sorted[0];
        max = sorted[sorted.length - 1];
      }
    }

    const entry = {
      name,
      type,
      nullable: nullCount > 0,
      null_count: nullCount,
      unique_count: uniqueSet.size,
    };
    if (min !== undefined) entry.min = min;
    if (max !== undefined) entry.max = max;
    return entry;
  });
}

export function cleanCsv(rawInput, options = {}) {
  if (typeof rawInput !== "string") {
    throw new Error("CSV input must be a string.");
  }

  const dedupe = options.dedupe !== false;
  const trim = options.trim !== false;
  const normalizeDates = options.normalize_dates !== false;
  const inferTypes = options.infer_types !== false;
  const normalizeCurrency = options.normalize_currency !== false;

  const hadBom = rawInput.startsWith("\uFEFF");
  const normalizedText = (hadBom ? rawInput.slice(1) : rawInput)
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");

  if (!normalizedText.trim()) {
    return {
      clean_csv: "",
      columns: [],
      rows: [],
      inferred_schema: [],
      stats: {
        raw_rows: 0,
        clean_rows: 0,
        blank_rows_removed: 0,
        duplicate_rows_removed: 0,
        repaired_quotes: 0,
        dates_normalized: 0,
        numbers_normalized: 0,
        delimiter_detected: options.delimiter || ",",
        had_bom: hadBom,
      },
    };
  }

  const delimiter =
    typeof options.delimiter === "string" && options.delimiter.length === 1
      ? options.delimiter
      : detectDelimiter(normalizedText);

  const { rows: parsedRows, repairedQuotes } = parseMessyCsv(normalizedText, delimiter);

  // Skip leading completely blank lines before header
  let headerIdx = 0;
  let blankRowsRemoved = 0;
  while (
    headerIdx < parsedRows.length &&
    parsedRows[headerIdx].every((cell) => cleanCellWhitespace(cell) === "")
  ) {
    blankRowsRemoved += 1;
    headerIdx += 1;
  }

  if (headerIdx >= parsedRows.length) {
    return {
      clean_csv: "",
      columns: [],
      rows: [],
      inferred_schema: [],
      stats: {
        raw_rows: 0,
        clean_rows: 0,
        blank_rows_removed: blankRowsRemoved,
        duplicate_rows_removed: 0,
        repaired_quotes: repairedQuotes,
        dates_normalized: 0,
        numbers_normalized: 0,
        delimiter_detected: delimiter,
        had_bom: hadBom,
      },
    };
  }

  const rawHeaderRow = parsedRows[headerIdx];
  const rawDataRows = parsedRows.slice(headerIdx + 1);

  // Filter completely blank rows before computing maxCols so trailing blank commas never spawn phantom columns
  const nonBlankDataRows = [];
  for (const r of rawDataRows) {
    if (r.every((cell) => cleanCellWhitespace(cell) === "")) {
      blankRowsRemoved += 1;
    } else {
      nonBlankDataRows.push(r);
    }
  }

  const maxCols = Math.max(
    rawHeaderRow.length,
    ...nonBlankDataRows.map((r) => r.length)
  );
  const columns = normalizeHeaders(rawHeaderRow, maxCols);

  // Detect per-column day-first date hint (e.g. if any row in column has 25/03/2026)
  const dayFirstColHint = columns.map((_, colIdx) => {
    for (const r of nonBlankDataRows) {
      const cell = cleanCellWhitespace(r[colIdx] ?? "");
      const m = cell.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
      if (m && Number(m[1]) > 12 && Number(m[2]) <= 12) {
        return true;
      }
    }
    return false;
  });

  let datesNormalized = 0;
  let numbersNormalized = 0;
  let duplicateRowsRemoved = 0;
  const seenRowKeys = new Set();
  const cleanRows = [];

  for (const rawRow of nonBlankDataRows) {
    const trimmedCells = columns.map((_, idx) => {
      const cell = rawRow[idx] ?? "";
      return trim ? cleanCellWhitespace(cell) : String(cell).replace(/[\uFEFF]/g, "");
    });

    const rowObj = {};
    const dedupeParts = [];
    let rowDatesNormalized = 0;
    let rowNumbersNormalized = 0;

    for (let idx = 0; idx < columns.length; idx += 1) {
      const colName = columns[idx];
      const cellStr = trimmedCells[idx];

      if (cellStr === "") {
        rowObj[colName] = null;
        dedupeParts.push("\u0000");
        continue;
      }

      let finalValue = cellStr;
      let handled = false;

      if (normalizeDates) {
        const isoDate = normalizeDateString(cellStr, dayFirstColHint[idx]);
        if (isoDate) {
          if (isoDate !== cellStr) rowDatesNormalized += 1;
          finalValue = isoDate;
          handled = true;
        }
      }

      if (!handled && inferTypes) {
        const lower = cellStr.toLowerCase();
        if (lower === "true") {
          finalValue = true;
          handled = true;
        } else if (lower === "false") {
          finalValue = false;
          handled = true;
        }
      }

      if (!handled && (inferTypes || normalizeCurrency)) {
        const parsedNum = parseCurrencyOrNumber(cellStr);
        if (parsedNum) {
          if (parsedNum.wasCurrency) {
            rowNumbersNormalized += 1;
            finalValue = inferTypes ? parsedNum.value : String(parsedNum.value);
            handled = true;
          } else if (inferTypes) {
            finalValue = parsedNum.value;
            handled = true;
          }
        }
      }

      rowObj[colName] = finalValue;
      dedupeParts.push(`${typeof finalValue}:${String(finalValue)}`);
    }

    if (dedupe) {
      const key = dedupeParts.join("\u0001");
      if (seenRowKeys.has(key)) {
        duplicateRowsRemoved += 1;
        continue;
      }
      seenRowKeys.add(key);
    }

    datesNormalized += rowDatesNormalized;
    numbersNormalized += rowNumbersNormalized;
    cleanRows.push(rowObj);
  }

  const inferredSchema = inferColumnSchema(columns, cleanRows);
  const cleanCsvText = serializeCsv(columns, cleanRows);

  return {
    clean_csv: cleanCsvText,
    columns,
    rows: cleanRows,
    inferred_schema: inferredSchema,
    stats: {
      raw_rows: rawDataRows.length,
      clean_rows: cleanRows.length,
      blank_rows_removed: blankRowsRemoved,
      duplicate_rows_removed: duplicateRowsRemoved,
      repaired_quotes: repairedQuotes,
      dates_normalized: datesNormalized,
      numbers_normalized: numbersNormalized,
      delimiter_detected: delimiter,
      had_bom: hadBom,
    },
  };
}
