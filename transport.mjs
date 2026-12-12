import { StdioServerTransport } from './vendor/mcp.mjs';
import { lstatSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:net';

export function serveShared(fd, path, createSession) {
  const inode = lstatSync(path).ino;
  const clients = new Set();
  let idle;
  function scheduleExit() {
    clearTimeout(idle);
    if (!clients.size) idle = setTimeout(stop, 10000);
  }
  function stop() {
    clearTimeout(idle);
    listener.close();
    for (const socket of clients) socket.destroy();
  }
  const listener = createServer((socket) => {
    clearTimeout(idle);
    clients.add(socket);
    const session = createSession();
    const transport = new StdioServerTransport(socket, socket);
    socket.once('close', () => {
      clients.delete(socket);
      session.close().catch(() => {});
      if (listener.listening) scheduleExit();
    });
    socket.on('error', () => socket.destroy());
    session.connect(transport).catch(() => socket.destroy());
  });
  listener.once('close', () => {
    // A new worker may already have replaced a stale pathname.
    if (lstatSync(path, { throwIfNoEntry: false })?.ino === inode) unlinkSync(path);
  });
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  listener.listen({fd}, scheduleExit);
}
