// A small WebSocket server side (RFC 6455), written by hand so Canto needs no library for it.
// It does what the terminal needs: text messages both ways, ping/pong and close. Messages from
// the browser are always masked; ours never are.

import { createHash } from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
export const MAX_MESSAGE_BYTES = 1024 * 1024;

export const acceptKey = (key) => createHash('sha1').update(`${key}${GUID}`).digest('base64');

// One frame to the browser. opcode: 1 text, 2 binary, 8 close, 9 ping, 10 pong.
export function encodeFrame(opcode, payload = '') {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const n = data.length;
  let header;
  if (n < 126) {
    header = Buffer.from([0x80 | opcode, n]);
  } else if (n < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(n, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(n), 2);
  }
  return Buffer.concat([header, data]);
}

// Turns the bytes arriving from the browser into whole messages: {opcode, payload}.
// A message sent in pieces (continuation frames) comes out as one.
export class FrameParser {
  #buffer = Buffer.alloc(0);
  #opcode = 0;
  #parts = [];
  #size = 0;

  push(chunk) {
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    const out = [];
    for (;;) {
      const b = this.#buffer;
      if (b.length < 2) break;
      const fin = !!(b[0] & 0x80);
      const opcode = b[0] & 0x0f;
      const masked = !!(b[1] & 0x80);
      let length = b[1] & 0x7f;
      let at = 2;
      if (length === 126) {
        if (b.length < 4) break;
        length = b.readUInt16BE(2);
        at = 4;
      } else if (length === 127) {
        if (b.length < 10) break;
        const big = b.readBigUInt64BE(2);
        if (big > BigInt(MAX_MESSAGE_BYTES)) throw new Error('Message too big.');
        length = Number(big);
        at = 10;
      }
      if (!masked) throw new Error('Browser frames must be masked.');
      if (length > MAX_MESSAGE_BYTES) throw new Error('Message too big.');
      if (b.length < at + 4 + length) break;
      const mask = b.subarray(at, at + 4);
      const payload = Buffer.from(b.subarray(at + 4, at + 4 + length));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
      this.#buffer = b.subarray(at + 4 + length);

      if (opcode >= 8) { // Control frames are never split.
        out.push({ opcode, payload });
        continue;
      }
      if (opcode !== 0) { this.#opcode = opcode; this.#parts = []; this.#size = 0; }
      this.#parts.push(payload);
      this.#size += payload.length;
      if (this.#size > MAX_MESSAGE_BYTES) throw new Error('Message too big.');
      if (fin) {
        out.push({ opcode: this.#opcode, payload: Buffer.concat(this.#parts) });
        this.#parts = [];
        this.#size = 0;
      }
    }
    return out;
  }
}

// Completes the handshake on an upgrade request and returns the connection, or null (after
// answering 400) when the request is not a WebSocket one. Callers check who is asking first.
export function acceptWebSocket(req, socket, head = Buffer.alloc(0)) {
  const key = req.headers['sec-websocket-key'];
  if (String(req.headers.upgrade ?? '').toLowerCase() !== 'websocket' || !key || req.headers['sec-websocket-version'] !== '13') {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    return null;
  }
  socket.write(['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${acceptKey(key)}`, '', ''].join('\r\n'));
  socket.setNoDelay(true);

  const parser = new FrameParser();
  const messageHandlers = [];
  const closeHandlers = [];
  let closed = false;
  const finish = () => {
    if (closed) return;
    closed = true;
    for (const handler of closeHandlers) handler();
  };
  const connection = {
    send(text) { if (!closed && socket.writable) socket.write(encodeFrame(1, text)); },
    close(code = 1000) {
      if (!closed && socket.writable) {
        const payload = Buffer.alloc(2);
        payload.writeUInt16BE(code);
        socket.write(encodeFrame(8, payload));
        socket.end();
      }
      finish();
    },
    onMessage(handler) { messageHandlers.push(handler); },
    onClose(handler) { closeHandlers.push(handler); },
  };
  const feed = (chunk) => {
    let messages;
    try { messages = parser.push(chunk); } catch { connection.close(1009); socket.destroy(); return; }
    for (const { opcode, payload } of messages) {
      if (opcode === 1 || opcode === 2) for (const handler of messageHandlers) handler(payload.toString('utf8'));
      else if (opcode === 9) socket.write(encodeFrame(10, payload));
      else if (opcode === 8) connection.close(1000);
    }
  };
  socket.on('data', feed);
  // The HTTP server leaves sockets half-open, so a browser that goes away sends only an "end".
  socket.on('end', () => { finish(); socket.end(); });
  socket.on('close', finish);
  socket.on('error', () => { finish(); socket.destroy(); });
  if (head.length) feed(head);
  return connection;
}
