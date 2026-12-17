'use strict';

const { spawn } = require('child_process');
const { encode, decode, Incomplete } = require('./msgpack');

const INITIALIZE_MODULE_READER_REQUEST = 0x2e;
const INITIALIZE_MODULE_READER_RESPONSE = 0x2f;
const READ_MODULE_REQUEST = 0x28;
const READ_MODULE_RESPONSE = 0x29;
const CLOSE_EXTERNAL_PROCESS = 0x32;

/**
 * A client for `hk read`, which serves hk's Pkl modules over Pkl's external
 * reader protocol (msgpack messages on stdin and stdout).
 */
class HkReader {
  constructor(hkPath) {
    this.hkPath = hkPath;
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = Buffer.alloc(0);
    this.child = null;
    this.ready = null;
  }

  start() {
    if (this.ready) return this.ready;
    this.child = spawn(this.hkPath, ['read'], { stdio: ['pipe', 'pipe', 'inherit'] });
    this.child.on('error', (error) => this.failAll(error));
    this.child.on('exit', () => this.failAll(new Error('`hk read` exited')));
    this.child.stdout.on('data', (chunk) => this.onData(chunk));
    this.ready = this.request(INITIALIZE_MODULE_READER_REQUEST, { scheme: 'hk' }).then(
      (response) => {
        if (!response.spec) throw new Error('`hk read` does not serve the hk: scheme');
      },
    );
    return this.ready;
  }

  failAll(error) {
    for (const { reject } of this.pending.values()) reject(error);
    this.pending.clear();
  }

  onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      let decoded;
      try {
        decoded = decode(this.buffer);
      } catch (error) {
        if (error instanceof Incomplete) return;
        this.failAll(error);
        return;
      }
      this.buffer = this.buffer.subarray(decoded.offset);
      const [, body] = decoded.value;
      const entry = this.pending.get(body.requestId);
      if (entry) {
        this.pending.delete(body.requestId);
        entry.resolve(body);
      }
    }
  }

  request(code, body) {
    const requestId = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject });
      this.child.stdin.write(encode([code, { requestId, ...body }]), (error) => {
        if (error) reject(error);
      });
    });
  }

  /** Reads the module at `uri` (such as `hk:/Config.pkl`). Resolves to its source. */
  async read(uri) {
    await this.start();
    const response = await this.request(READ_MODULE_REQUEST, { evaluatorId: 0, uri });
    if (response.error) throw new Error(response.error);
    return response.contents;
  }

  close() {
    if (this.child && !this.child.killed) {
      try {
        this.child.stdin.write(encode([CLOSE_EXTERNAL_PROCESS, {}]));
      } catch (_) {}
      this.child.kill();
    }
  }
}

module.exports = { HkReader };
