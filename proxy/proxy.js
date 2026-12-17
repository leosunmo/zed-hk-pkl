'use strict';

/*
 * Sits between Zed and Pkl LSP, which does not know the `hk:` URI scheme the
 * way Zed needs it:
 *
 *  - Locations inside hk's modules come back as `pkl-lsp://` URIs, which Zed
 *    cannot open. They are rewritten to files holding the same modules,
 *    written to a cache directory.
 *  - Source links in hover text become links to the matching tag on GitHub.
 *  - `Builtins.<name>` has no type or documentation to Pkl LSP, because the
 *    generated module imports each builtin dynamically. Hover, completion and
 *    go-to-definition are completed from the builtin's own module.
 *
 * Usage: node proxy.js <hk> <cache dir> <server command> [server args...]
 */

const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const { HkModules } = require('./modules');
const { describeBuiltin, markdownFor } = require('./enrich');

const [hkPath, cacheRoot, command, ...commandArgs] = process.argv.slice(2);
const log = (message) => process.stderr.write(`[hk-proxy] ${message}\n`);

const modules = new HkModules(hkPath, cacheRoot, log);

const server = spawn(command, commandArgs, { stdio: ['pipe', 'pipe', 'inherit'] });
server.on('error', (error) => {
  log(`cannot start ${command}: ${error.message}`);
  process.exit(1);
});
server.on('exit', (code) => process.exit(code === null ? 1 : code));
process.stdin.on('end', () => server.kill());
process.on('exit', () => modules.reader.close());

/** Splits an LSP byte stream into JSON messages. */
function frames(onMessage) {
  let buffer = Buffer.alloc(0);
  return (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const headerEnd = buffer.indexOf('\r\n\r\n');
      if (headerEnd < 0) return;
      const header = buffer.toString('ascii', 0, headerEnd);
      const length = /content-length:\s*(\d+)/i.exec(header);
      if (!length) throw new Error(`LSP message without Content-Length: ${header}`);
      const total = headerEnd + 4 + Number(length[1]);
      if (buffer.length < total) return;
      const body = buffer.subarray(headerEnd + 4, total);
      buffer = buffer.subarray(total);
      onMessage(body);
    }
  };
}

function frame(text) {
  const body = Buffer.from(text, 'utf8');
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'), body]);
}

const methodsById = new Map();

process.stdin.on(
  'data',
  frames((body) => {
    try {
      const message = JSON.parse(body.toString('utf8'));
      if (message.id !== undefined && message.method) methodsById.set(message.id, message.method);
    } catch (_) {}
    server.stdin.write(frame(body.toString('utf8')));
  }),
);

let queue = Promise.resolve();
server.stdout.on(
  'data',
  frames((body) => {
    queue = queue.then(() => handleServerMessage(body.toString('utf8'))).catch((error) => {
      log(`error: ${error.stack || error}`);
    });
  }),
);

const ENRICHED_METHODS = new Set([
  'textDocument/hover',
  'textDocument/completion',
  'textDocument/definition',
]);

async function handleServerMessage(text) {
  const mentionsModules = text.includes('external_reader');
  const mightComplete = text.includes('"result"') && !text.includes('"method"');
  if (!mentionsModules && !mightComplete) {
    process.stdout.write(frame(text));
    return;
  }
  let message;
  try {
    message = JSON.parse(text);
  } catch (_) {
    process.stdout.write(frame(text));
    return;
  }
  const method = message.method === undefined ? methodsById.get(message.id) : undefined;
  if (message.method === undefined) methodsById.delete(message.id);
  if (!mentionsModules && !ENRICHED_METHODS.has(method)) {
    process.stdout.write(frame(text));
    return;
  }
  if (await modules.ensure()) {
    if (message.result) {
      if (method === 'textDocument/hover') enrichHover(message.result);
      else if (method === 'textDocument/completion') enrichCompletion(message.result);
      else if (method === 'textDocument/definition') retargetDefinition(message.result);
    }
    rewriteStrings(message);
  }
  process.stdout.write(frame(JSON.stringify(message)));
}

const EXTERNAL_URI = /pkl-lsp:\/\/external_reader\/hk%3A%2F([^\s)#"'\\]*)(#[^\s)"'\\]*)?/g;

function modulePathOf(encoded) {
  const decoded = decodeURIComponent(encoded);
  return decoded.endsWith('.pkl.pkl') ? decoded.slice(0, -4) : decoded;
}

function isOwnModule(modulePath) {
  return !modulePath.startsWith('git/') && modules.exists(modulePath);
}

/** Rewrites hk module URIs in place. Whole-string URIs become files, links in text go to GitHub. */
function rewriteStrings(node) {
  if (Array.isArray(node)) {
    node.forEach((item, index) => {
      if (typeof item === 'string') node[index] = rewriteString(item);
      else if (item && typeof item === 'object') rewriteStrings(item);
    });
  } else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (typeof value === 'string') node[key] = rewriteString(value);
      else if (value && typeof value === 'object') rewriteStrings(value);
    }
  }
}

function rewriteString(value) {
  if (!value.includes('external_reader')) return value;
  const whole = new RegExp(`^${EXTERNAL_URI.source}$`).exec(value);
  if (whole) {
    const modulePath = modulePathOf(whole[1]);
    return isOwnModule(modulePath) ? pathToFileURL(modules.filePath(modulePath)).href : value;
  }
  return value.replace(EXTERNAL_URI, (match, encoded, fragment) => {
    const modulePath = modulePathOf(encoded);
    return isOwnModule(modulePath) ? modules.githubUrl(modulePath, fragment) : match;
  });
}

/** Name of a builtin, if `name` is one. */
function builtinModule(name) {
  const modulePath = `builtins/${name}.pkl`;
  return /^\w+$/.test(name) && modules.exists(modulePath) ? modulePath : null;
}

function builtinMarkdown(name) {
  const modulePath = builtinModule(name);
  if (!modulePath) return null;
  const info = describeBuiltin(modules.source(modulePath));
  return markdownFor(name, info, modules.githubUrl(modulePath), modulePath);
}

function enrichHover(result) {
  const contents = result.contents;
  if (!contents || typeof contents.value !== 'string') return;
  const signature = /^```pkl\n(\w+): unknown\n```/.exec(contents.value);
  if (!signature || !/\bin \[Builtins\]\(/.test(contents.value)) return;
  const details = builtinMarkdown(signature[1]);
  if (!details) return;
  contents.value = `\`\`\`pkl\n${signature[1]}: Step\n\`\`\`\n\n---\n\n${details}`;
}

function enrichCompletion(result) {
  const items = Array.isArray(result) ? result : result.items;
  if (!Array.isArray(items)) return;
  for (const item of items) {
    const documentation = item.documentation;
    const documented = typeof documentation === 'string' ? documentation : documentation && documentation.value;
    if (documented || typeof item.label !== 'string') continue;
    if (item.detail && item.detail.trim() !== 'unknown') continue;
    const details = builtinMarkdown(item.label);
    if (!details) continue;
    item.detail = 'Step';
    item.documentation = { kind: 'markdown', value: details };
  }
}

/** Sends go-to-definition on `Builtins.<name>` to the builtin's own module. */
function retargetDefinition(result) {
  const locations = Array.isArray(result) ? result : [result];
  for (const location of locations) {
    if (!location || typeof location.uri !== 'string') continue;
    const target = /^pkl-lsp:\/\/external_reader\/hk%3A%2FBuiltins\.pkl\.pkl/.test(location.uri);
    if (!target || !location.range) continue;
    const line = (modules.source('Builtins.pkl') || '').split('\n')[location.range.start.line] || '';
    const declaration = /^(\w+)\s*=\s*import\("(builtins\/[^"]+\.pkl)"\)/.exec(line);
    if (!declaration || !modules.exists(declaration[2])) continue;
    const lines = modules.source(declaration[2]).split('\n');
    const index = lines.findIndex((text) => text.startsWith(`${declaration[1]} =`));
    if (index < 0) continue;
    location.uri = `pkl-lsp://external_reader/hk%3A%2F${encodeURIComponent(declaration[2])}.pkl`;
    location.range = {
      start: { line: index, character: 0 },
      end: { line: index, character: declaration[1].length },
    };
  }
}
