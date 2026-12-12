// SPDX-License-Identifier: MIT
// Unix socket files for the tests of the session checks.
import Gio from 'gi://Gio';

const newSocket = () => Gio.Socket.new(Gio.SocketFamily.UNIX, Gio.SocketType.STREAM, Gio.SocketProtocol.DEFAULT);

// A Unix socket file at path. listening: a server listens on it; close the returned
// socket after the test. Else the file stays after the socket is closed, as after a
// compositor crash (SIGKILL): nothing accepts, and a connect is refused.
export function unixSocket(path, listening) {
    const socket = newSocket();
    socket.bind(Gio.UnixSocketAddress.new(path), true);
    if (listening) {
        socket.listen();
        return socket;
    }
    socket.close();
    return null;
}

// A listening socket whose accept queue is full: a non-blocking connect gives
// WOULD_BLOCK (EAGAIN). Returns {close()} for the server and the queued client.
export function fullSocket(path) {
    const server = newSocket();
    server.bind(Gio.UnixSocketAddress.new(path), true);
    server.set_listen_backlog(0);
    server.listen();
    const clients = [];
    // Fill the queue: connect until a connect would block (a few at most).
    for (let i = 0; i < 8; i++) {
        const client = newSocket();
        client.set_blocking(false);
        try {
            client.connect(Gio.UnixSocketAddress.new(path), null);
            clients.push(client);
        } catch (e) {
            client.close();
            if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.WOULD_BLOCK)) {
                return {close: () => [...clients, server].forEach(s => s.close())};
            }
            throw e;
        }
    }
    throw new Error('the accept queue does not fill');
}
