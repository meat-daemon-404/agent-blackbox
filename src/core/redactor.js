/**
 * Secret Redactor for agent-blackbox.
 * Scrubs API keys, tokens, credentials, private keys, emails, and .env secrets
 * BEFORE any trace export or shareable .agentcast.html generation.
 * Zero external dependencies.
 */

export const REDACTION_RULES = [
  {
    id: 'pem_private_key',
    label: 'PEM Private Key',
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: '[REDACTED:PRIVATE_KEY]'
  },
  {
    id: 'anthropic_key',
    label: 'Anthropic API Key',
    pattern: /\bsk-ant-(?:api\d+-)?[A-Za-z0-9_-]{16,}\b/g,
    replacement: '[REDACTED:ANTHROPIC_KEY]'
  },
  {
    id: 'openai_key',
    label: 'OpenAI API Key',
    pattern: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}\b/g,
    replacement: '[REDACTED:OPENAI_KEY]'
  },
  {
    id: 'github_fine_grained',
    label: 'GitHub Fine-Grained Token',
    pattern: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g,
    replacement: '[REDACTED:GITHUB_TOKEN]'
  },
  {
    id: 'github_token',
    label: 'GitHub Token',
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
    replacement: '[REDACTED:GITHUB_TOKEN]'
  },
  {
    id: 'aws_access_key',
    label: 'AWS Access Key ID',
    pattern: /\b(?:AKIA|ASIA|AGPA|AIDA|AROA)[0-9A-Z]{16}\b/g,
    replacement: '[REDACTED:AWS_ACCESS_KEY]'
  },
  {
    id: 'aws_secret_key',
    label: 'AWS Secret Access Key',
    pattern: /((?:aws_secret_access_key|AWS_SECRET_ACCESS_KEY)\s*[:=]\s*['"]?)([A-Za-z0-9/+=]{24,})(['"]?)/g,
    replacement: '$1[REDACTED:AWS_SECRET_KEY]$3',
    groupCheck: 2
  },
  {
    id: 'slack_token',
    label: 'Slack Token',
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g,
    replacement: '[REDACTED:SLACK_TOKEN]'
  },
  {
    id: 'google_api_key',
    label: 'Google API Key',
    pattern: /\bAIza[0-9A-Za-z_-]{32,}\b/g,
    replacement: '[REDACTED:GOOGLE_API_KEY]'
  },
  {
    id: 'stripe_key',
    label: 'Stripe Key',
    pattern: /\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{20,}\b/g,
    replacement: '[REDACTED:STRIPE_KEY]'
  },
  {
    id: 'jwt_token',
    label: 'JWT Token',
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replacement: '[REDACTED:JWT]'
  },
  {
    id: 'bearer_token',
    label: 'Bearer Token',
    pattern: /\b(Bearer\s+)([A-Za-z0-9._~+/=-]{16,})/gi,
    replacement: '$1[REDACTED:BEARER_TOKEN]',
    groupCheck: 2
  },
  {
    id: 'basic_auth_url',
    label: 'URL Credentials',
    pattern: /(https?:\/\/|postgres(?:ql)?:\/\/|mysql:\/\/|redis:\/\/|mongodb(?:\+srv)?:\/\/)(?!\[REDACTED:[A-Z0-9_]+\]@)([^:@\s/]+):([^@\s/]+)@/gi,
    replacement: '$1[REDACTED:URL_CREDENTIALS]@',
    groupCheck: 3
  },
  {
    id: 'env_secret_assignment',
    label: '.env Secret Assignment',
    pattern: /^((?:export\s+)?[A-Z][A-Z0-9_]*(?:API_KEY|ACCESS_KEY|SECRET_KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|CLIENT_SECRET|DATABASE_URL|WEBHOOK_SECRET|AUTH_KEY)[A-Z0-9_]*\s*=\s*)(['"]?)([^\r\n'"]{6,})\2/gm,
    replacement: '$1$2[REDACTED:ENV_SECRET]$2',
    groupCheck: 3
  },
  {
    id: 'json_secret_kv',
    label: 'JSON Secret Field',
    pattern: /(["'](?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|auth[_-]?token|secret[_-]?key|password|passwd|private[_-]?key|authorization)["']\s*:\s*["'])([^"'\r\n]{6,})(["'])/gi,
    replacement: '$1[REDACTED:SECRET]$3',
    groupCheck: 2
  },
  {
    id: 'email_address',
    label: 'Email Address',
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    replacement: '[REDACTED:EMAIL]'
  }
];

const ALREADY_REDACTED_RE = /^\[REDACTED:[A-Z0-9_]+\]$/;

/**
 * Redacts sensitive patterns inside a single string.
 * @param {string} input
 * @param {object} [options]
 * @param {string[]} [options.extraPatterns] Optional custom literal strings to scrub.
 * @returns {{ text: string, count: number, countsByRule: Record<string, number> }}
 */
export function redactText(input, options = {}) {
  if (typeof input !== 'string' || input.length === 0) {
    return { text: input, count: 0, countsByRule: {} };
  }

  let text = input;
  let count = 0;
  const countsByRule = {};

  for (const rule of REDACTION_RULES) {
    const regex = new RegExp(rule.pattern.source, rule.pattern.flags);
    text = text.replace(regex, (...args) => {
      const fullMatch = args[0];
      if (rule.groupCheck) {
        const value = args[rule.groupCheck];
        if (!value || ALREADY_REDACTED_RE.test(value)) {
          return fullMatch;
        }
      }
      if (ALREADY_REDACTED_RE.test(fullMatch)) {
        return fullMatch;
      }
      count += 1;
      countsByRule[rule.id] = (countsByRule[rule.id] || 0) + 1;
      return rule.replacement.replace(/\$(\d)/g, (_, idx) => args[Number(idx)] ?? '');
    });
  }

  if (Array.isArray(options.extraPatterns)) {
    for (const secret of options.extraPatterns) {
      if (typeof secret === 'string' && secret.length >= 4 && text.includes(secret)) {
        const parts = text.split(secret);
        const hits = parts.length - 1;
        text = parts.join('[REDACTED:CUSTOM]');
        count += hits;
        countsByRule.custom = (countsByRule.custom || 0) + hits;
      }
    }
  }

  return { text, count, countsByRule };
}

/**
 * Recursively scrubs strings inside any JSON-compatible value without mutating input.
 * @template T
 * @param {T} value
 * @param {object} [options]
 * @returns {{ value: T, report: { totalRedactions: number, countsByRule: Record<string, number>, redactedFields: string[] } }}
 */
export function redactObject(value, options = {}) {
  const countsByRule = {};
  const redactedFields = [];
  let totalRedactions = 0;

  function mergeCounts(ruleCounts, path) {
    for (const [k, v] of Object.entries(ruleCounts)) {
      countsByRule[k] = (countsByRule[k] || 0) + v;
    }
    if (path && !redactedFields.includes(path) && redactedFields.length < 200) {
      redactedFields.push(path);
    }
  }

  function walk(node, path, depth) {
    if (depth > 32) return node;
    if (typeof node === 'string') {
      const res = redactText(node, options);
      if (res.count > 0) {
        totalRedactions += res.count;
        mergeCounts(res.countsByRule, path);
      }
      return res.text;
    }
    if (Array.isArray(node)) {
      return node.map((item, idx) => walk(item, `${path}[${idx}]`, depth + 1));
    }
    if (node && typeof node === 'object') {
      const out = {};
      for (const [key, val] of Object.entries(node)) {
        const childPath = path ? `${path}.${key}` : key;
        if (
          typeof val === 'string' &&
          val.length >= 4 &&
          !ALREADY_REDACTED_RE.test(val) &&
          /^(api[_-]?key|access[_-]?token|refresh[_-]?token|secret|client[_-]?secret|password|passwd|private[_-]?key|auth[_-]?token)$/i.test(key)
        ) {
          out[key] = '[REDACTED:SECRET_FIELD]';
          totalRedactions += 1;
          mergeCounts({ secret_field_key: 1 }, childPath);
        } else {
          out[key] = walk(val, childPath, depth + 1);
        }
      }
      return out;
    }
    return node;
  }

  const scrubbed = walk(value, '', 0);
  return {
    value: scrubbed,
    report: {
      totalRedactions,
      countsByRule,
      redactedFields,
      rulesEvaluated: REDACTION_RULES.length,
      scrubbedAt: new Date().toISOString()
    }
  };
}

/**
 * Checks whether a string contains any unredacted secret matches.
 * @param {string} input
 * @returns {{ clean: boolean, matches: Array<{ ruleId: string, label: string, count: number }> }}
 */
export function scanSecrets(input) {
  if (typeof input !== 'string' || input.length === 0) {
    return { clean: true, matches: [] };
  }
  const matches = [];
  for (const rule of REDACTION_RULES) {
    const regex = new RegExp(rule.pattern.source, rule.pattern.flags);
    let hitCount = 0;
    let m;
    while ((m = regex.exec(input)) !== null) {
      const full = m[0];
      if (rule.groupCheck) {
        const val = m[rule.groupCheck];
        if (!val || ALREADY_REDACTED_RE.test(val)) continue;
      }
      if (ALREADY_REDACTED_RE.test(full)) continue;
      hitCount += 1;
      if (m.index === regex.lastIndex) regex.lastIndex += 1;
    }
    if (hitCount > 0) {
      matches.push({ ruleId: rule.id, label: rule.label, count: hitCount });
    }
  }
  return { clean: matches.length === 0, matches };
}

/**
 * Produces a redacted copy of an entire flight document (including all branches and steps).
 * @param {object} flight
 * @param {object} [options]
 * @returns {{ flight: object, report: object }}
 */
export function redactFlight(flight, options = {}) {
  const { value, report } = redactObject(flight, options);
  value.redaction = {
    redacted: true,
    totalRedactions: report.totalRedactions,
    countsByRule: report.countsByRule,
    redactedFieldsCount: report.redactedFields.length,
    scrubbedAt: report.scrubbedAt
  };
  return { flight: value, report };
}
