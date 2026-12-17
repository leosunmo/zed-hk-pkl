'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { HkReader } = require('./hk_reader');

/**
 * hk's Pkl modules, written to disk once per hk version so an editor can open
 * them as ordinary files (`hk:/` URIs are not openable in Zed).
 */
class HkModules {
  constructor(hkPath, cacheRoot, log) {
    this.hkPath = hkPath;
    this.cacheRoot = cacheRoot;
    this.log = log;
    this.reader = new HkReader(hkPath);
    this.version = null;
    this.dir = null;
    this.materialized = null;
  }

  /** Resolves to true when the modules are on disk. */
  ensure() {
    if (!this.materialized) {
      this.materialized = this.materialize().then(
        () => true,
        (error) => {
          this.log(`could not materialize hk modules: ${error.message}`);
          return false;
        },
      );
    }
    return this.materialized;
  }

  async materialize() {
    const output = execFileSync(this.hkPath, ['--version'], { encoding: 'utf8' });
    const match = /\d+\.\d+\.\d+\S*/.exec(output);
    if (!match) throw new Error(`cannot parse hk version from ${JSON.stringify(output)}`);
    this.version = match[0];
    this.dir = path.join(this.cacheRoot, `hk-${this.version}`);
    if (fs.existsSync(path.join(this.dir, '.complete'))) return;

    const staging = `${this.dir}.tmp-${process.pid}`;
    fs.rmSync(staging, { recursive: true, force: true });
    const seen = new Set();
    const queue = ['Config.pkl', 'Builtins.pkl'];
    while (queue.length > 0) {
      const modulePath = queue.shift();
      if (seen.has(modulePath)) continue;
      seen.add(modulePath);
      let source;
      try {
        source = await this.reader.read(`hk:/${modulePath}`);
      } catch (error) {
        this.log(`skipping hk:/${modulePath}: ${error.message}`);
        continue;
      }
      const target = path.join(staging, modulePath);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, source, { mode: 0o444 });
      for (const relative of relativeImports(source)) {
        queue.push(path.posix.normalize(path.posix.join(path.posix.dirname(modulePath), relative)));
      }
    }
    fs.writeFileSync(path.join(staging, '.complete'), this.version);
    fs.rmSync(this.dir, { recursive: true, force: true });
    fs.renameSync(staging, this.dir);
    this.reader.close();
  }

  filePath(modulePath) {
    return this.dir ? path.join(this.dir, modulePath) : null;
  }

  exists(modulePath) {
    const file = this.filePath(modulePath);
    return file !== null && fs.existsSync(file);
  }

  source(modulePath) {
    return this.exists(modulePath) ? fs.readFileSync(this.filePath(modulePath), 'utf8') : null;
  }

  /** Link to the module at the tag of the hk version in use. */
  githubUrl(modulePath, fragment) {
    const base = `https://github.com/jdx/hk`;
    const tag = `v${this.version}`;
    if (modulePath === 'Builtins.pkl') {
      return `${base}/tree/${tag}/pkl/builtins`;
    }
    const line = /^#L(\d+)/.exec(fragment || '');
    return `${base}/blob/${tag}/pkl/${modulePath}${line ? `#L${line[1]}` : ''}`;
  }
}

function relativeImports(source) {
  const found = new Set();
  const pattern = /\bimport\*?\s*\(?\s*"([^"\n]+\.pkl)"/g;
  let match;
  while ((match = pattern.exec(source)) !== null) {
    if (!match[1].includes(':') && !match[1].includes('*')) found.add(match[1]);
  }
  return found;
}

module.exports = { HkModules };
