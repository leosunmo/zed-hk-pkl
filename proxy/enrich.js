'use strict';

const MAX_GLOBS = 6;

/** What an hk builtin module says about itself, extracted from its source. */
function describeBuiltin(source) {
  const info = { category: null, description: null, miseTools: [], indicators: [], globs: [], commands: [] };
  const meta = /@Builtins\.meta\s*\{([\s\S]*?)\n\}/.exec(source);
  if (meta) {
    const body = meta[1];
    info.category = firstString(/category\s*=\s*"((?:[^"\\]|\\.)*)"/, body);
    info.description = firstString(/description\s*=\s*"((?:[^"\\]|\\.)*)"/, body);
    const tools = /mise_tools\s*=\s*List\(([^)]*)\)/.exec(body);
    if (tools) info.miseTools = [...tools[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]);
    for (const m of body.matchAll(/\b(file|glob)\s*=\s*"((?:[^"\\]|\\.)*)"/g)) {
      info.indicators.push(`${m[1]}: ${m[2]}`);
    }
  }
  const step = meta ? source.replace(meta[0], '') : source;
  const glob = /^ {2}glob\s*=\s*/m.exec(step);
  if (glob) info.globs = stringsIn(expressionAt(step, glob.index + glob[0].length));
  const wanted = ['check', 'check_list_files', 'check_diff', 'fix'];
  info.commands = wanted.filter((name) => new RegExp(`^ {2}${name}\\s*=`, 'm').test(step));
  return info;
}

/**
 * The Pkl expression starting at `start`: a string literal, or a call such as
 * `List("a", "b")` that may span lines. Parentheses inside strings are skipped.
 */
function expressionAt(text, start) {
  let index = start;
  while (index < text.length && /\s/.test(text[index])) index++;
  const begin = index;
  const skipString = () => {
    const raw = /^(#+)"/.exec(text.slice(index, index + 8));
    if (!raw && text[index] !== '"') return false;
    const opening = raw ? raw[0] : '"';
    const closing = '"' + (raw ? raw[1] : '');
    const end = text.indexOf(closing, index + opening.length);
    index = end < 0 ? text.length : end + closing.length;
    return true;
  };
  if (skipString()) return text.slice(begin, index);
  while (index < text.length && /[\w.]/.test(text[index])) index++;
  if (text[index] !== '(') return text.slice(begin, index);
  let depth = 0;
  while (index < text.length) {
    if (skipString()) continue;
    const char = text[index++];
    if (char === '(') depth++;
    else if (char === ')' && --depth === 0) break;
  }
  return text.slice(begin, index);
}

function stringsIn(expression) {
  return [...expression.matchAll(/(#+)"([\s\S]*?)"\1|"((?:[^"\\]|\\.)*)"/g)].map((m) => m[2] ?? m[3]);
}

function firstString(pattern, text) {
  const match = pattern.exec(text);
  return match ? match[1].replace(/\\(.)/g, '$1') : null;
}

function markdownFor(name, info, sourceUrl, modulePath) {
  const lines = [];
  const heading = info.category ? `**${name}** (${info.category})` : `**${name}**`;
  lines.push(info.description ? `${heading}: ${info.description}` : heading);
  const facts = [];
  if (info.globs.length > 0) {
    const shown = info.globs.slice(0, MAX_GLOBS).map((g) => `\`${g}\``).join(', ');
    const more = info.globs.length > MAX_GLOBS ? ` and ${info.globs.length - MAX_GLOBS} more` : '';
    facts.push(`Selects files matching ${shown}${more}.`);
  }
  if (info.commands.length > 0) facts.push(`Commands: ${info.commands.map((c) => `\`${c}\``).join(', ')}.`);
  if (info.miseTools.length > 0) facts.push(`mise tools: ${info.miseTools.map((t) => `\`${t}\``).join(', ')}.`);
  if (info.indicators.length > 0) facts.push(`Detected by: ${info.indicators.map((i) => `\`${i}\``).join(', ')}.`);
  if (facts.length > 0) lines.push(facts.join('\n\n'));
  lines.push(`in [${modulePath}](${sourceUrl})`);
  return lines.join('\n\n');
}

module.exports = { describeBuiltin, markdownFor };
