function stripCommentsAndTrailingCommas(text) {
  let out = "";
  let inString = false;
  let quoteChar = '"';
  let escaped = false;
  let repaired = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === quoteChar) {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      quoteChar = '"';
      out += ch;
      continue;
    }

    // Single-line // comment
    if (ch === "/" && next === "/") {
      repaired = true;
      i += 2;
      while (i < text.length && text[i] !== "\n") i++;
      if (i < text.length) out += "\n";
      continue;
    }

    // Multi-line /* ... */ comment
    if (ch === "/" && next === "*") {
      repaired = true;
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 1;
      continue;
    }

    out += ch;
  }

  // Remove trailing commas before } or ] outside strings
  let cleaned = "";
  inString = false;
  escaped = false;
  for (let i = 0; i < out.length; i++) {
    const ch = out[i];
    if (inString) {
      cleaned += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      cleaned += ch;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j])) j++;
      if (out[j] === "}" || out[j] === "]") {
        repaired = true;
        continue;
      }
    }
    cleaned += ch;
  }

  return { text: cleaned, repaired };
}

function unwrapFences(raw) {
  let text = String(raw || "");
  let hadBom = false;
  let repaired = false;

  if (text.charCodeAt(0) === 0xfeff) {
    hadBom = true;
    repaired = true;
    text = text.slice(1);
  }

  const trimmed = text.trim();
  const fenceMatch = trimmed.match(/```(?:json|jsonl|ndjson|javascript|js)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    repaired = true;
    return { text: fenceMatch[1].trim(), hadBom, repaired };
  }
  return { text: trimmed, hadBom, repaired };
}

function parseJsonOrJsonl(rawText) {
  const unwrapped = unwrapFences(rawText);
  let repaired = unwrapped.repaired;
  let candidate = unwrapped.text;

  // Attempt 1: direct JSON.parse
  try {
    const parsed = JSON.parse(candidate);
    return {
      format: Array.isArray(parsed) ? "json_array" : "json_object",
      items: Array.isArray(parsed) ? parsed : [parsed],
      repaired,
      hadBom: unwrapped.hadBom,
    };
  } catch {
    // continue to repair
  }

  // Attempt 2: strip comments & trailing commas
  const stripped = stripCommentsAndTrailingCommas(candidate);
  if (stripped.repaired) repaired = true;
  try {
    const parsed = JSON.parse(stripped.text);
    return {
      format: Array.isArray(parsed) ? "json_array" : "json_object",
      items: Array.isArray(parsed) ? parsed : [parsed],
      repaired: true,
      hadBom: unwrapped.hadBom,
    };
  } catch {
    // continue
  }

  // Attempt 3: JSONL / NDJSON (each non-empty line is JSON)
  const lines = stripped.text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length > 1) {
    const parsedLines = [];
    let allOk = true;
    for (const line of lines) {
      try {
        parsedLines.push(JSON.parse(line));
      } catch {
        allOk = false;
        break;
      }
    }
    if (allOk && parsedLines.length > 0) {
      return {
        format: "jsonl",
        items: parsedLines,
        repaired,
        hadBom: unwrapped.hadBom,
      };
    }
  }

  // Attempt 4: extract first balanced [...] or {...} block embedded in prose
  const firstBracket = stripped.text.search(/[\[{]/);
  const lastBracket = Math.max(stripped.text.lastIndexOf("]"), stripped.text.lastIndexOf("}"));
  if (firstBracket !== -1 && lastBracket > firstBracket) {
    const slice = stripped.text.slice(firstBracket, lastBracket + 1);
    const cleanedSlice = stripCommentsAndTrailingCommas(slice).text;
    try {
      const parsed = JSON.parse(cleanedSlice);
      return {
        format: Array.isArray(parsed) ? "json_array_extracted" : "json_object_extracted",
        items: Array.isArray(parsed) ? parsed : [parsed],
        repaired: true,
        hadBom: unwrapped.hadBom,
      };
    } catch {
      // fall through
    }
  }

  throw new Error("Unable to parse input as JSON, JSONL, or repairable JSON block.");
}

function flattenRecord(obj, { separator = ".", prefix = "", maxDepth = 8 } = {}, depth = 0, out = {}) {
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
    out[prefix || "value"] = obj;
    return out;
  }

  const entries = Object.entries(obj);
  if (entries.length === 0 && prefix) {
    out[prefix] = null;
    return out;
  }

  for (const [k, v] of entries) {
    const key = prefix ? `${prefix}${separator}${k}` : k;
    if (v !== null && typeof v === "object" && !Array.isArray(v) && depth < maxDepth) {
      flattenRecord(v, { separator, prefix: key, maxDepth }, depth + 1, out);
    } else if (Array.isArray(v)) {
      const allPrimitives = v.every((x) => x === null || typeof x !== "object");
      out[key] = allPrimitives ? v.join(" | ") : JSON.stringify(v);
    } else {
      out[key] = v;
    }
  }
  return out;
}

function cleanValue(val, { trim = true, coerceNumbers = true } = {}) {
  if (val === undefined || val === null) return null;
  if (typeof val === "string") {
    const s = trim ? val.trim() : val;
    if (s === "" || /^(null|none|n\/a|na|undefined)$/i.test(s)) return null;
    if (coerceNumbers) {
      if (/^(true|false)$/i.test(s)) return s.toLowerCase() === "true";
      if (/^-?\d+(?:\.\d+)?$/.test(s) && !/^0\d/.test(s)) {
        const n = Number(s);
        if (Number.isFinite(n)) return n;
      }
      const curMatch = s.match(/^\$\s*(-?\d{1,3}(?:,\d{3})*(?:\.\d+)?|-?\d+(?:\.\d+)?)$/);
      if (curMatch) {
        const n = Number(curMatch[1].replace(/,/g, ""));
        if (Number.isFinite(n)) return n;
      }
    }
    return s;
  }
  return val;
}

function csvEscape(v) {
  if (v === null || v === undefined) return "";
  const s = typeof v === "object" ? JSON.stringify(v) : String(v);
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function inferSchema(records, columns) {
  return columns.map((col) => {
    const types = new Set();
    const uniques = new Set();
    let nullCount = 0;
    let minVal = null;
    let maxVal = null;

    for (const row of records) {
      const v = row[col];
      if (v === null || v === undefined) {
        nullCount += 1;
        continue;
      }
      const t = typeof v === "number" ? "number" : typeof v === "boolean" ? "boolean" : typeof v === "object" ? "object" : "string";
      types.add(t);
      uniques.add(typeof v === "object" ? JSON.stringify(v) : String(v));
      if (t === "number") {
        if (minVal === null || v < minVal) minVal = v;
        if (maxVal === null || v > maxVal) maxVal = v;
      }
    }

    const colType = types.size === 0 ? "null" : types.size === 1 ? [...types][0] : "mixed";
    return {
      name: col,
      type: colType,
      nullable: nullCount > 0,
      null_count: nullCount,
      unique_count: uniques.size,
      ...(colType === "number" && minVal !== null ? { min: minVal, max: maxVal } : {}),
    };
  });
}

export function normalizeJsonPayload(input, options = {}) {
  const flatten = options.flatten !== false;
  const dedupe = options.dedupe !== false;
  const trim = options.trim !== false;
  const coerceNumbers = options.coerce_numbers !== false;
  const separator = typeof options.separator === "string" && options.separator ? options.separator : ".";

  let format = "json_array";
  let rawItems = [];
  let repairedSyntax = false;
  let hadBom = false;

  if (typeof input === "string") {
    const parsed = parseJsonOrJsonl(input);
    format = parsed.format;
    rawItems = parsed.items;
    repairedSyntax = parsed.repaired;
    hadBom = parsed.hadBom;
  } else if (Array.isArray(input)) {
    format = "json_array";
    rawItems = input;
  } else if (input !== null && typeof input === "object") {
    format = "json_object";
    rawItems = [input];
  } else {
    throw new Error("Input must be a JSON/JSONL string, JSON object, or JSON array.");
  }

  const normalizedAll = rawItems.map((item) => {
    const base = flatten ? flattenRecord(item, { separator }) : item && typeof item === "object" && !Array.isArray(item) ? { ...item } : { value: item };
    const cleaned = {};
    for (const [k, v] of Object.entries(base)) {
      const cleanKey = trim ? k.trim() : k;
      cleaned[cleanKey] = cleanValue(v, { trim, coerceNumbers });
    }
    return cleaned;
  });

  const colSet = new Set();
  for (const row of normalizedAll) {
    for (const key of Object.keys(row)) colSet.add(key);
  }
  const columns = [...colSet];

  // Fill missing keys as null for rectangular schema consistency
  const rectangular = normalizedAll.map((row) => {
    const full = {};
    for (const col of columns) {
      full[col] = Object.prototype.hasOwnProperty.call(row, col) ? row[col] : null;
    }
    return full;
  });

  let records = rectangular;
  let duplicatesRemoved = 0;
  if (dedupe) {
    const seen = new Set();
    records = [];
    for (const row of rectangular) {
      const sig = JSON.stringify(row);
      if (seen.has(sig)) {
        duplicatesRemoved += 1;
      } else {
        seen.add(sig);
        records.push(row);
      }
    }
  }

  const csvLines = [
    columns.map(csvEscape).join(","),
    ...records.map((r) => columns.map((c) => csvEscape(r[c])).join(",")),
  ];

  return {
    format_detected: format,
    columns,
    records,
    flattened_csv: csvLines.join("\n"),
    inferred_schema: inferSchema(records, columns),
    stats: {
      raw_records: rawItems.length,
      clean_records: records.length,
      duplicates_removed: duplicatesRemoved,
      columns_count: columns.length,
      repaired_syntax: repairedSyntax,
      had_bom: hadBom,
    },
  };
}
