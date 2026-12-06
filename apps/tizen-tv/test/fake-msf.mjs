// Emulates the channel relay that Samsung TVs serve on :8001 (Multiscreen /
// Smart View, "MSF"), following the framing used by Samsung's msf.js:
//   client -> server: {method:'ms.channel.emit', params:{event, data, to}}
//   server -> client: {event:'ms.channel.connect', data:{id, clients}},
//                     {event:'ms.channel.clientConnect'|'ms.channel.clientDisconnect', data:client},
//                     {event, data, from}   (user events)
// `to` may be 'host' | 'broadcast' (everyone else) | 'all' | clientId | [clientIds].
// Also answers GET /api/v2/ with a device-info document like a real TV.
import http from 'node:http';
import { WebSocketServer } from 'ws';

export async function startFakeMsf({ port = 0, deviceIp = '127.0.0.1', name = 'Fake Samsung TV' } = {}) {
  const channels = new Map(); // channelId -> Map(id -> {ws, client})
  const log = [];
  let seq = 0;
  const server = http.createServer((req, res) => {
    if (req.url === '/api/v2/' || req.url === '/api/v2') {
      res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
      res.end(JSON.stringify({ id: 'uuid:fake-tv', name, type: 'Samsung SmartTV', uri: `http://${deviceIp}:${server.address().port}/api/v2/`,
        device: { name, modelName: 'QE55S90HAEXTK', type: 'Samsung SmartTV', ip: deviceIp, id: 'uuid:fake-tv' } }));
    } else { res.writeHead(404); res.end(); }
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const m = /^\/api\/v2\/channels\/([^?]+)(\?.*)?$/.exec(req.url || '');
    if (!m) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      const ch = decodeURIComponent(m[1]); const q = new URLSearchParams(m[2] || '');
      if (!channels.has(ch)) channels.set(ch, new Map());
      const members = channels.get(ch);
      const id = 'c' + (++seq) + '-' + Math.random().toString(16).slice(2, 8);
      // The TV app joins with name=TV from the TV itself: it is the host.
      const isHost = q.get('name') === 'TV' && ![...members.values()].some((x) => x.client.isHost);
      const client = { id, attributes: Object.fromEntries(q), isHost, connectTime: Date.now() };
      const send = (w, o) => { if (w.readyState === 1) w.send(JSON.stringify(o)); };
      for (const other of members.values()) send(other.ws, { event: 'ms.channel.clientConnect', data: client });
      members.set(id, { ws, client });
      send(ws, { event: 'ms.channel.connect', data: { id, clients: [...members.values()].map((x) => x.client) } });
      ws.on('message', (buf) => {
        let msg; try { msg = JSON.parse(String(buf)); } catch { return; }
        if (msg.method !== 'ms.channel.emit' || !msg.params) return;
        const { event, data, to } = msg.params; log.push({ ch, from: id, event, to, data });
        const targets = Array.isArray(to) ? to : [to ?? 'broadcast'];
        for (const [mid, mem] of members) {
          const hit = targets.some((t) => t === mid || t === 'all' || (t === 'broadcast' && mid !== id) || (t === 'host' && mem.client.isHost));
          if (hit) send(mem.ws, { event, data, from: id });
        }
      });
      ws.on('close', () => {
        members.delete(id);
        for (const other of members.values()) send(other.ws, { event: 'ms.channel.clientDisconnect', data: client });
      });
    });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return {
    port: server.address().port, log, channels,
    /** Drops every socket (simulates the phone leaving Wi-Fi / TV service restart). */
    kick(filter = () => true) { for (const m of channels.values()) for (const x of m.values()) if (filter(x.client)) x.ws.terminate(); },
    close: () => new Promise((r) => { for (const m of channels.values()) for (const x of m.values()) x.ws.terminate(); wss.close(); server.close(() => r()); }),
  };
}
