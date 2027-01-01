/**
 * Trace Importers for agent-blackbox.
 * Supports generic JSONL transcripts, OpenAI Chat/Responses tool logs,
 * and Claude/Anthropic message/tool_use/tool_result logs.
 */

import readline from 'node:readline';
import { Readable } from 'node:stream';
import { FlightRecorder } from './recorder.js';
import { getDemoFlights } from '../demo/flights.js';
import { isOtlpPayload, importOtlpJson } from './otlp.js';

function extractText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part?.type === 'text') return part.text || '';
        if (part?.type === 'thinking') return part.thinking || '';
        return JSON.stringify(part);
      })
      .filter(Boolean)
      .join('\n');
  }
  if (content && typeof content === 'object') {
    return JSON.stringify(content, null, 2);
  }
  return '';
}

function mapGenericEntry(entry) {
  const typeMap = {
    user: 'prompt',
    system: 'prompt',
    prompt: 'prompt',
    thinking: 'thought',
    thought: 'thought',
    reasoning: 'thought',
    assistant: 'decision',
    decision: 'decision',
    tool_call: 'tool_call',
    function_call: 'tool_call',
    tool_result: 'tool_result',
    function_result: 'tool_result',
    tool: 'tool_result',
    patch: 'file_patch',
    file_patch: 'file_patch',
    diff: 'file_patch',
    test: 'test_run',
    test_run: 'test_run',
    error: 'error'
  };
  const rawType = String(entry.type || entry.role || entry.kind || 'thought').toLowerCase();
  const type = typeMap[rawType] || 'thought';
  return {
    type,
    title: entry.title || entry.summary || `${entry.tool || entry.name || type}`,
    timestamp: entry.timestamp || entry.ts || entry.createdAt || new Date().toISOString(),
    content: entry.content ?? entry.text ?? entry.message ?? '',
    tool: entry.tool ?? entry.name ?? null,
    args: entry.args ?? entry.arguments ?? entry.input ?? null,
    output: entry.output ?? entry.result ?? null,
    patch: entry.patch ?? entry.diff ?? null,
    files: entry.files ?? null,
    exitCode: entry.exitCode ?? entry.exit_code ?? null,
    tokens: entry.tokens ?? entry.usage ?? {},
    latencyMs: entry.latencyMs ?? entry.latency_ms ?? entry.durationMs ?? 0,
    model: entry.model ?? null,
    meta: entry.meta ?? null
  };
}

/**
 * Converts OpenAI Chat/Responses style log entries into recorder steps.
 */
function parseOpenAIEntries(entries) {
  const steps = [];
  for (const e of entries) {
    const usage = e.usage || {};
    const tokens = {
      input: usage.prompt_tokens ?? usage.input_tokens ?? 0,
      output: usage.completion_tokens ?? usage.output_tokens ?? 0
    };

    if (e.role === 'user' || e.role === 'system') {
      steps.push({
        type: 'prompt',
        title: e.role === 'system' ? 'System instruction' : 'User prompt',
        content: extractText(e.content),
        tokens,
        latencyMs: e.latency_ms || 0,
        timestamp: e.timestamp
      });
    } else if (e.role === 'assistant') {
      if (e.content) {
        steps.push({
          type: Array.isArray(e.tool_calls) && e.tool_calls.length ? 'thought' : 'decision',
          title: 'Assistant response',
          content: extractText(e.content),
          tokens,
          latencyMs: e.latency_ms || 0,
          model: e.model,
          timestamp: e.timestamp
        });
      }
      if (Array.isArray(e.tool_calls)) {
        for (const tc of e.tool_calls) {
          const fn = tc.function || tc;
          let args = fn.arguments;
          if (typeof args === 'string') {
            try {
              args = JSON.parse(args);
            } catch {
              // keep raw string
            }
          }
          steps.push({
            type: 'tool_call',
            title: `Call ${fn.name || 'tool'}`,
            tool: fn.name || 'tool',
            args,
            content: typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(args || {}),
            tokens: e.content ? {} : tokens,
            latencyMs: e.latency_ms || 0,
            timestamp: e.timestamp
          });
        }
      }
    } else if (e.role === 'tool' || e.type === 'function_call_output') {
      const out = extractText(e.content ?? e.output);
      const isTest = /PASS|FAIL|Tests:|\bpytest\b|\bnode --test\b/i.test(out);
      const failed = /\bFAIL\b|Error:|exit code [1-9]/i.test(out);
      steps.push({
        type: isTest ? 'test_run' : 'tool_result',
        title: e.name ? `Result from ${e.name}` : 'Tool output',
        tool: e.name || 'tool',
        output: out,
        content: out.slice(0, 240),
        exitCode: failed ? 1 : 0,
        latencyMs: e.latency_ms || 0,
        timestamp: e.timestamp
      });
    } else {
      steps.push(mapGenericEntry(e));
    }
  }
  return steps;
}

/**
 * Converts Anthropic/Claude messages with content blocks (text/thinking/tool_use/tool_result).
 */
function parseClaudeEntries(entries) {
  const steps = [];
  for (const e of entries) {
    const usage = e.usage || {};
    const tokens = {
      input: usage.input_tokens ?? 0,
      output: usage.output_tokens ?? 0
    };
    const blocks = Array.isArray(e.content) ? e.content : null;

    if (!blocks) {
      steps.push(mapGenericEntry(e));
      continue;
    }

    for (let i = 0; i < blocks.length; i += 1) {
      const b = blocks[i];
      const blockTokens = i === 0 ? tokens : {};
      if (b.type === 'thinking') {
        steps.push({
          type: 'thought',
          title: 'Model thinking',
          content: b.thinking || b.text || '',
          tokens: blockTokens,
          latencyMs: e.latency_ms || 0,
          model: e.model
        });
      } else if (b.type === 'text') {
        steps.push({
          type: e.role === 'user' ? 'prompt' : 'decision',
          title: e.role === 'user' ? 'User prompt' : 'Assistant message',
          content: b.text || '',
          tokens: blockTokens,
          latencyMs: e.latency_ms || 0,
          model: e.model
        });
      } else if (b.type === 'tool_use') {
        const isPatch = /patch|edit|write/i.test(b.name || '') && (b.input?.patch || b.input?.diff);
        steps.push({
          type: isPatch ? 'file_patch' : 'tool_call',
          title: `${b.name || 'tool_use'}`,
          tool: b.name || 'tool',
          args: b.input || {},
          patch: b.input?.patch || b.input?.diff || null,
          content: JSON.stringify(b.input || {}, null, 2),
          tokens: blockTokens,
          latencyMs: e.latency_ms || 0
        });
      } else if (b.type === 'tool_result') {
        const out = extractText(b.content);
        const isError = Boolean(b.is_error);
        const isTest = /PASS|FAIL|Tests:/i.test(out);
        steps.push({
          type: isTest ? 'test_run' : isError ? 'error' : 'tool_result',
          title: isError ? 'Tool error' : isTest ? 'Test output' : 'Tool result',
          output: out,
          content: out.slice(0, 240),
          exitCode: isError ? 1 : 0,
          latencyMs: e.latency_ms || 0
        });
      }
    }
  }
  return steps;
}

/**
 * Detects trace format from parsed entries.
 * @param {Array<object>} entries
 * @returns {'claude'|'openai'|'generic'}
 */
export function detectTraceFormat(entries) {
  for (const e of entries) {
    if (Array.isArray(e?.content) && e.content.some((b) => ['tool_use', 'tool_result', 'thinking'].includes(b?.type))) {
      return 'claude';
    }
    if (Array.isArray(e?.tool_calls) || e?.role === 'tool' || e?.type === 'function_call_output') {
      return 'openai';
    }
  }
  return 'generic';
}

/**
 * Parses a JSONL (or JSON array) transcript into a normalized Flight document.
 * @param {string} rawText
 * @param {object} [options]
 * @param {string} [options.format='auto'] 'auto' | 'generic' | 'openai' | 'claude'
 * @param {string} [options.title]
 * @param {string} [options.repo]
 * @param {string} [options.agent]
 * @param {string} [options.model]
 * @param {string[]} [options.tags]
 */
export function importJsonlTranscript(rawText, options = {}) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) {
    throw new Error('Cannot import empty transcript.');
  }

  const skippedLines = [];
  let entries = [];
  if (trimmed.startsWith('{') && (options.format === 'otlp' || !options.format || options.format === 'auto')) {
    try {
      const maybeObj = JSON.parse(trimmed);
      if (isOtlpPayload(maybeObj)) {
        const res = importOtlpJson(maybeObj, options);
        return { ...res, skippedLines: [] };
      }
    } catch {
      // fall through to JSONL line parser
    }
  }
  if (trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) throw new Error('JSON array expected.');
    entries = parsed;
  } else {
    const lines = trimmed.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim().length > 0);
    for (let i = 0; i < lines.length; i += 1) {
      try {
        const parsedLine = JSON.parse(lines[i]);
        if (parsedLine && typeof parsedLine === 'object' && !Array.isArray(parsedLine)) {
          entries.push(parsedLine);
        } else if (options.skipInvalidLines) {
          skippedLines.push({ line: i + 1, reason: 'Expected JSON object entry' });
        } else {
          throw new Error('Expected JSON object entry');
        }
      } catch (err) {
        if (options.skipInvalidLines) {
          skippedLines.push({ line: i + 1, reason: err.message });
        } else {
          throw new Error(`Invalid JSONL on line ${i + 1}: ${err.message}`);
        }
      }
    }
  }
  if (entries.length === 0) {
    throw new Error('No valid transcript entries found to import.');
  }

  const format = !options.format || options.format === 'auto' ? detectTraceFormat(entries) : options.format;
  const steps =
    format === 'claude'
      ? parseClaudeEntries(entries)
      : format === 'openai'
        ? parseOpenAIEntries(entries)
        : entries.map(mapGenericEntry);

  const rec = new FlightRecorder({
    title: options.title || `Imported ${format.toUpperCase()} Flight`,
    description: options.description || `Imported ${steps.length} steps from ${format} transcript`,
    repo: options.repo || 'workspace/imported',
    agent: options.agent || format,
    model: options.model || entries.find((e) => e?.model)?.model || 'unknown-model',
    tags: options.tags || ['imported', format]
  });

  for (const step of steps) {
    rec.recordStep(step);
  }

  return { flight: rec.snapshot(), format, importedSteps: steps.length, skippedLines };
}

/**
 * Streams a JSONL transcript line-by-line from a Node Readable stream or async iterable
 * with bounded format-detection buffering so large traces ingest with low peak memory.
 *
 * @param {import('node:stream').Readable|AsyncIterable<string|Buffer>} input
 * @param {object} [options]
 * @param {string} [options.format='auto'] 'auto' | 'generic' | 'openai' | 'claude'
 * @param {number} [options.sampleSize=5] Entries buffered for auto format detection
 * @param {boolean} [options.skipInvalidLines=false]
 * @param {number} [options.maxLines] Optional hard cap on non-empty lines consumed
 * @param {string} [options.id]
 * @param {string} [options.title]
 * @param {string} [options.description]
 * @param {string} [options.repo]
 * @param {string} [options.agent]
 * @param {string} [options.model]
 * @param {string[]} [options.tags]
 * @param {(step: object, index: number) => void} [options.onStep]
 */
export async function importJsonlStream(input, options = {}) {
  if (!input || typeof input[Symbol.asyncIterator] !== 'function') {
    throw new Error('importJsonlStream requires a Readable stream or async iterable.');
  }

  const maxLines = options.maxLines !== undefined ? Number(options.maxLines) : Infinity;
  if (!Number.isFinite(maxLines) && options.maxLines !== undefined) {
    throw new Error('maxLines must be a finite positive number.');
  }
  if (Number.isFinite(maxLines) && maxLines < 1) {
    throw new Error('maxLines must be >= 1.');
  }

  const sampleSize = Math.max(1, Number(options.sampleSize) || 5);
  const explicitFormat = options.format && options.format !== 'auto' ? options.format : null;
  let resolvedFormat = explicitFormat;
  let detectedModel = options.model || null;
  let rec = null;
  const sampleEntries = [];
  const skippedLines = [];
  let lineNo = 0;
  let nonEmptyLines = 0;
  let importedSteps = 0;
  let bytesRead = 0;
  let firstLine = true;

  const ensureRecorder = (fmt) => {
    if (rec) return rec;
    resolvedFormat = fmt;
    rec = new FlightRecorder({
      ...(options.id ? { id: options.id } : {}),
      title: options.title || `Streamed ${fmt.toUpperCase()} Flight`,
      description: options.description || `Stream-imported from ${fmt} JSONL transcript`,
      repo: options.repo || 'workspace/imported',
      agent: options.agent || fmt,
      model: detectedModel || 'unknown-model',
      tags: options.tags || ['imported', 'stream', fmt]
    });
    return rec;
  };

  const entryToSteps = (entry, fmt) => {
    if (fmt === 'claude') return parseClaudeEntries([entry]);
    if (fmt === 'openai') return parseOpenAIEntries([entry]);
    return [mapGenericEntry(entry)];
  };

  const recordEntry = (entry) => {
    if (!detectedModel && entry?.model) detectedModel = entry.model;
    const r = ensureRecorder(resolvedFormat || 'generic');
    const steps = entryToSteps(entry, resolvedFormat);
    for (const step of steps) {
      const recorded = r.recordStep(step);
      if (typeof options.onStep === 'function') {
        options.onStep(recorded, importedSteps);
      }
      importedSteps += 1;
    }
  };

  const stream = typeof input.read === 'function' ? input : Readable.from(input);
  const rl = readline.createInterface({
    input: stream,
    crlfDelay: Infinity
  });

  try {
    for await (const rawLine of rl) {
      lineNo += 1;
      bytesRead += Buffer.byteLength(rawLine, 'utf8') + 1;
      const line = firstLine ? rawLine.replace(/^\uFEFF/, '') : rawLine;
      firstLine = false;
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (nonEmptyLines >= maxLines) break;
      nonEmptyLines += 1;

      let parsed;
      try {
        parsed = JSON.parse(trimmed);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Expected JSON object entry');
        }
      } catch (err) {
        if (options.skipInvalidLines) {
          skippedLines.push({ line: lineNo, reason: err.message });
          continue;
        }
        throw new Error(`Invalid JSONL on line ${lineNo}: ${err.message}`);
      }

      if (!detectedModel && parsed.model) detectedModel = parsed.model;

      if (!resolvedFormat) {
        sampleEntries.push(parsed);
        if (sampleEntries.length >= sampleSize) {
          const fmt = detectTraceFormat(sampleEntries);
          ensureRecorder(fmt);
          for (const se of sampleEntries) recordEntry(se);
          sampleEntries.length = 0;
        }
      } else {
        recordEntry(parsed);
      }
    }
  } finally {
    rl.close();
  }

  if (sampleEntries.length > 0) {
    const fmt = detectTraceFormat(sampleEntries);
    ensureRecorder(fmt);
    for (const se of sampleEntries) recordEntry(se);
    sampleEntries.length = 0;
  }

  if (!rec || importedSteps === 0) {
    throw new Error('No valid transcript entries found in stream to import.');
  }

  const flight = rec.snapshot();
  return {
    flight,
    format: resolvedFormat,
    importedSteps,
    linesProcessed: nonEmptyLines,
    bytesRead,
    skippedLines
  };
}

export { getDemoFlights };
