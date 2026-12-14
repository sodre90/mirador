type Said = Record<string, Record<string, string>>;

/** Stands in for the broker's signaling: a challenge for each host connection, and what each one said. */
export function fakeBroker({ checksAddresses = false } = {}) {
  const connections: { said: Said[]; socket: Bun.ServerWebSocket<{ challenge: string }> }[] = [];
  let challenges = 0;
  const server = Bun.serve({
    port: 0,
    fetch: (request, server) => (server.upgrade(request, { data: { challenge: `challenge-${++challenges}` } }) ? undefined : new Response("no", { status: 400 })),
    websocket: {
      data: {} as { challenge: string },
      open(socket) {
        connections.push({ said: [], socket });
        socket.send(JSON.stringify({ challenge: socket.data.challenge, ...(checksAddresses && { addresses: true }) }));
      },
      message(socket, raw) {
        connections.find((connection) => connection.socket === socket)?.said.push(JSON.parse(String(raw)));
      },
    },
  });
  return { url: `ws://127.0.0.1:${server.port}/signal`, connections, stop: () => server.stop(true) };
}

