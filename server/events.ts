import type { FastifyReply } from 'fastify';

/* Server-sent events: after any change the server tells every open counter which data changed,
   and each browser refetches just that. Owners and cashiers get the same signal; the data
   itself is still fetched through the normal, role-checked API. */

export type Topic = 'products' | 'sales' | 'returns' | 'stock' | 'expenses' | 'staff' | 'settings' | 'devices';

export class Bus {
  private clients = new Set<{ reply: FastifyReply; staffId: string; deviceId: string }>();

  attach(reply: FastifyReply, staffId: string, deviceId: string) {
    const c = { reply, staffId, deviceId };
    reply.hijack();   // Fastify must not manage (or wait on) this never-ending response
    reply.raw.socket?.setKeepAlive(true);
    reply.raw.socket?.setNoDelay(true);
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    reply.raw.write('retry: 3000\n\n');
    const ping = setInterval(() => reply.raw.write(': ping\n\n'), 25e3);
    this.clients.add(c);
    const done = () => { clearInterval(ping); this.clients.delete(c); };
    reply.raw.on('close', done);
    reply.request.raw.on('close', done);
  }

  emit(topics: Topic[]) {
    const msg = `event: changed\ndata: ${JSON.stringify({ topics })}\n\n`;
    for (const c of this.clients) c.reply.raw.write(msg);
  }

  /** Signs out the open screens of a blocked person or a removed counter. */
  kick(match: { staffId?: string; deviceId?: string }) {
    for (const c of this.clients) {
      if ((match.staffId && c.staffId === match.staffId) || (match.deviceId && c.deviceId === match.deviceId)) {
        c.reply.raw.write('event: signout\ndata: {}\n\n');
      }
    }
  }

  closeAll() { for (const c of this.clients) c.reply.raw.end(); this.clients.clear(); }
}
