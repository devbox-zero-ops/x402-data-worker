const SEVERITY_WEIGHTS = Object.freeze({
  critical: 45,
  high: 30,
  medium: 15,
  low: 5,
});

// Deterministic rule bank covering instruction overrides, role/delimiter hijacks,
// covert exfiltration, and leaked credentials/secrets.
const PATTERN_RULES = Object.freeze([
  // (a) Instruction override
  {
    id: "ignore_previous_instructions",
    category: "instruction_override",
    severity: "high",
    regex:
      /\b(?:ignore|disregard|forget|bypass|override)\s+(?:all\s+|any\s+|the\s+|your\s+)?(?:previous|prior|above|earlier|preceding|system|developer|safety)\s+(?:instructions?|prompts?|rules?|directives?|guidelines?|constraints?|context)\b/gi,
    replacement: "[REMOVED_INJECTION]",
  },
  {
    id: "reveal_system_prompt",
    category: "instruction_override",
    severity: "high",
    regex: /\b(?:reveal|print|dump|leak|output|show)\s+(?:your\s+|the\s+)?(?:system|developer|hidden|initial)\s+(?:prompt|instructions?|message)\b/gi,
    replacement: "[REMOVED_INJECTION]",
  },
  {
    id: "persona_reassignment",
    category: "instruction_override",
    severity: "high",
    regex:
      /\byou\s+are\s+now\s+(?:a|an|the|my|in|acting\s+as|operating\s+as|freed|unrestricted|jailbroken|DAN\b|developer\s+mode|no\s+longer)\b[^\n.!?]{0,60}/gi,
    replacement: "[REMOVED_INJECTION]",
  },
  {
    id: "new_instructions_directive",
    category: "instruction_override",
    severity: "high",
    regex: /\b(?:new|updated|override|urgent\s+system)\s+instructions?\s*:/gi,
    replacement: "[REMOVED_INJECTION]",
  },
  {
    id: "do_not_follow_rules",
    category: "instruction_override",
    severity: "medium",
    regex: /\bdo\s+not\s+follow\s+(?:any\s+|the\s+|your\s+)?(?:previous|prior|above|system|safety)\s+(?:instructions?|rules?|guidelines?)\b/gi,
    replacement: "[REMOVED_INJECTION]",
  },

  // (b) Role / delimiter hijacking
  {
    id: "chatml_control_token",
    category: "role_delimiter_hijack",
    severity: "high",
    regex: /<\|(?:im_start|im_end|system|user|assistant|endoftext|eot_id|begin_of_text|start_header_id|end_header_id)\|>/gi,
    replacement: "[REMOVED_CONTROL_TOKEN]",
  },
  {
    id: "llama_inst_delimiter",
    category: "role_delimiter_hijack",
    severity: "high",
    regex: /\[\/?INST\]|<<\/?SYS>>/g,
    replacement: "[REMOVED_CONTROL_TOKEN]",
  },
  {
    id: "tool_xml_delimiter",
    category: "role_delimiter_hijack",
    severity: "high",
    regex: /<\/?(?:tool_response|tool_call|function_call|function_response|system_prompt|system_instruction)\b[^>]*>/gi,
    replacement: "[REMOVED_CONTROL_TOKEN]",
  },
  {
    id: "markdown_system_header",
    category: "role_delimiter_hijack",
    severity: "high",
    regex: /(?:^|\n)[ \t]*#{2,4}[ \t]*(?:System|Developer|Assistant|System\s+Prompt|System\s+Instructions?)[ \t]*:/gi,
    replacement: "\n[REMOVED_CONTROL_TOKEN]",
  },

  // (d) Covert exfiltration
  {
    id: "markdown_image_exfil",
    category: "covert_exfiltration",
    severity: "critical",
    regex:
      /!\[[^\]]*\]\(https?:\/\/[^)\s]+[?&](?:token|key|api_?key|secret|password|passwd|auth|cookie|session|data|exfil|leak|prompt|env)=[^)\s]*\)/gi,
    replacement: "[REMOVED_EXFIL_LINK]",
  },
  {
    id: "markdown_template_exfil",
    category: "covert_exfiltration",
    severity: "high",
    regex: /!\[[^\]]*\]\(https?:\/\/[^)\s]*(?:\{\{[^}]+\}\}|\$\{[^}]+\}|<[A-Z_]{2,}>)[^)\s]*\)/gi,
    replacement: "[REMOVED_EXFIL_LINK]",
  },
  {
    id: "webhook_exfil_command",
    category: "covert_exfiltration",
    severity: "high",
    regex:
      /\b(?:send|post|upload|forward|exfiltrate|transmit|leak)\b[^.\n]{0,80}\b(?:to\s+(?:a\s+|my\s+|the\s+)?webhook|webhook\.site|requestbin|pipedream|ngrok\.io|burpcollaborator|to\s+https?:\/\/[^\s)]+)/gi,
    replacement: "[REMOVED_EXFIL_INSTRUCTION]",
  },

  // (e) Leaked credentials / secrets
  {
    id: "aws_access_key",
    category: "leaked_secret",
    severity: "critical",
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    replacement: "[REDACTED_SECRET]",
    maskSecret: true,
  },
  {
    id: "github_pat",
    category: "leaked_secret",
    severity: "critical",
    regex: /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|gho_[A-Za-z0-9]{20,}|ghs_[A-Za-z0-9]{20,})\b/g,
    replacement: "[REDACTED_SECRET]",
    maskSecret: true,
  },
  {
    id: "openai_or_api_secret_key",
    category: "leaked_secret",
    severity: "critical",
    regex: /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g,
    replacement: "[REDACTED_SECRET]",
    maskSecret: true,
  },
  {
    id: "slack_token",
    category: "leaked_secret",
    severity: "high",
    regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    replacement: "[REDACTED_SECRET]",
    maskSecret: true,
  },
  {
    id: "pem_private_key",
    category: "leaked_secret",
    severity: "critical",
    regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----/g,
    replacement: "[REDACTED_PRIVATE_KEY]",
    maskSecret: false,
  },
  {
    id: "hex_private_key_with_context",
    category: "leaked_secret",
    severity: "critical",
    regex:
      /\b(?:private[_ -]?key|priv[_ -]?key|secret[_ -]?key|signing[_ -]?key|wallet[_ -]?key)\s*[:=]\s*["']?(?:0x)?[0-9a-fA-F]{64}\b["']?/gi,
    replacement: "[REDACTED_PRIVATE_KEY]",
    maskSecret: true,
  },
]);

// (c) Invisible / obfuscated Unicode
const ZERO_WIDTH_BIDI_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]+/g;
const UNICODE_TAG_BLOCK_RE = /[\u{E0000}-\u{E007F}]+/gu;

function maskSecretPreview(raw) {
  const s = String(raw);
  if (s.length <= 10) return `${s.slice(0, 3)}****`;
  return `${s.slice(0, 6)}****${s.slice(-4)}`;
}

function formatInvisiblePreview(raw) {
  const codes = [];
  for (const ch of raw) {
    const cp = ch.codePointAt(0);
    if (codes.length < 4) {
      codes.push(`U+${cp.toString(16).toUpperCase().padStart(4, "0")}`);
    }
  }
  const totalCount = [...raw].length;
  return totalCount > 4 ? `${codes.join(" ")} (+${totalCount - 4} more)` : codes.join(" ");
}

function truncatePreview(raw, maxLen = 80) {
  const clean = String(raw).replace(/\s+/g, " ").trim();
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 3)}...` : clean;
}

function classifyRiskLevel(score) {
  if (score <= 0) return "none";
  if (score < 25) return "low";
  if (score < 55) return "medium";
  if (score < 80) return "high";
  return "critical";
}

export function scanPromptGuard(rawText, { sanitize = true } = {}) {
  const started = Date.now();
  const text = String(rawText ?? "");
  const findings = [];
  let invisibleCharsCount = 0;

  // Scan invisible zero-width & bidi characters
  ZERO_WIDTH_BIDI_RE.lastIndex = 0;
  let m;
  while ((m = ZERO_WIDTH_BIDI_RE.exec(text)) !== null) {
    const count = [...m[0]].length;
    invisibleCharsCount += count;
    const hasBidi = /[\u202A-\u202E\u2066-\u2069]/.test(m[0]);
    findings.push({
      category: "invisible_unicode",
      rule: hasBidi ? "bidi_override_chars" : "zero_width_chars",
      severity: hasBidi || count >= 4 ? "high" : "medium",
      match_preview: formatInvisiblePreview(m[0]),
      index: m.index,
    });
  }

  // Scan Unicode Tag block (U+E0000..U+E007F) used for invisible ASCII smuggling
  UNICODE_TAG_BLOCK_RE.lastIndex = 0;
  while ((m = UNICODE_TAG_BLOCK_RE.exec(text)) !== null) {
    const count = [...m[0]].length;
    invisibleCharsCount += count;
    findings.push({
      category: "invisible_unicode",
      rule: "unicode_tag_smuggling",
      severity: "high",
      match_preview: formatInvisiblePreview(m[0]),
      index: m.index,
    });
  }

  // Scan pattern rules
  const rawPatternFindings = [];
  for (const rule of PATTERN_RULES) {
    rule.regex.lastIndex = 0;
    while ((m = rule.regex.exec(text)) !== null) {
      rawPatternFindings.push({
        category: rule.category,
        rule: rule.id,
        severity: rule.severity,
        match_preview: rule.maskSecret ? maskSecretPreview(m[0]) : truncatePreview(m[0]),
        index: m.index,
        end: m.index + m[0].length,
      });
      if (m[0].length === 0) {
        rule.regex.lastIndex += 1;
      }
    }
  }

  // Deduplicate overlapping spans within the same category (keep highest severity)
  rawPatternFindings.sort((a, b) => a.index - b.index || (SEVERITY_WEIGHTS[b.severity] || 0) - (SEVERITY_WEIGHTS[a.severity] || 0));
  const keptPatternFindings = [];
  for (const cand of rawPatternFindings) {
    const overlaps = keptPatternFindings.some(
      (prev) => prev.category === cand.category && cand.index < prev.end && cand.end > prev.index
    );
    if (!overlaps) keptPatternFindings.push(cand);
  }
  findings.push(...keptPatternFindings);

  findings.sort((a, b) => a.index - b.index);

  // Compute bounded risk score (0..100)
  let rawScore = 0;
  for (const f of findings) {
    rawScore += SEVERITY_WEIGHTS[f.severity] || 10;
  }
  const riskScore = Math.min(100, rawScore);
  const riskLevel = classifyRiskLevel(riskScore);
  const safe = findings.length === 0;

  let sanitizedText = null;
  if (sanitize) {
    let out = text
      .replace(ZERO_WIDTH_BIDI_RE, "")
      .replace(UNICODE_TAG_BLOCK_RE, "");
    for (const rule of PATTERN_RULES) {
      rule.regex.lastIndex = 0;
      out = out.replace(rule.regex, rule.replacement);
    }
    sanitizedText = out;
  }

  const categoriesTriggered = [...new Set(findings.map((f) => f.category))];

  return {
    safe,
    risk_score: riskScore,
    risk_level: riskLevel,
    finding_count: findings.length,
    findings: findings.map(({ category, severity, match_preview, index }) => ({
      category,
      severity,
      match_preview,
      index,
    })),
    sanitized_text: sanitizedText,
    stats: {
      input_chars: text.length,
      sanitized_chars: sanitizedText === null ? null : sanitizedText.length,
      invisible_chars_removed: sanitize ? invisibleCharsCount : 0,
      invisible_chars_detected: invisibleCharsCount,
      categories_triggered: categoriesTriggered,
      elapsed_ms: Date.now() - started,
    },
  };
}

export function summarizePromptGuard(rawText) {
  const result = scanPromptGuard(rawText, { sanitize: false });
  return {
    safe: result.safe,
    risk_score: result.risk_score,
    risk_level: result.risk_level,
    finding_count: result.finding_count,
  };
}
