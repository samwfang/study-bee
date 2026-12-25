/** Talks to the app's own server. The browser-only version of this file is web/src/backend.js. */
export const inBrowser = false;
export const listening = null; // the server always uses the larger model
export const waiting = { message: '', onchange() {} };
const UNREACHABLE = "Can't reach the app. Is it still running?";

export async function api(path, { method = 'GET', json, body } = {}) {
  if (json) body = JSON.stringify(json);
  let res;
  try {
    res = await fetch('/api' + path, { method, body, headers: json ? { 'Content-Type': 'application/json' } : {} });
  } catch {
    throw new Error(UNREACHABLE);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(typeof data?.detail === 'string' ? data.detail : 'Something went wrong. Please try again.');
  return data;
}

export const sound = path => '/api' + path;

/** Turns one stream of speech into letters, replying { n, letters, end } as each piece of audio is heard. */
export class Ear {
  constructor(onreply, onclose) { Object.assign(this, { onreply, onclose }); }

  async open() {
    this.socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/hear`);
    this.socket.onmessage = e => this.onreply(JSON.parse(e.data));
    await new Promise((ok, fail) => {
      this.socket.onopen = ok;
      this.socket.onclose = this.socket.onerror = () => fail(new Error(UNREACHABLE));
    });
    this.socket.onclose = this.socket.onerror = () => this.onclose();
  }

  #send(data) { if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(data); }
  start(n) { this.#send(JSON.stringify({ start: n })); }
  hear(pcm) { this.#send(pcm); }
  finish() { this.#send('end'); }
  close() { this.socket?.close(); }
}
