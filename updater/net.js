// SPDX-License-Identifier: MIT
// HTTP GET with libsoup 3.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';
import {VERSION} from './version.js';

Gio._promisify(Soup.Session.prototype, 'send_async');
Gio._promisify(Gio.InputStream.prototype, 'read_bytes_async');
Gio._promisify(Gio.InputStream.prototype, 'close_async');

// The largest response body. The boundary files are below 1 MiB; a larger body is
// not an answer of the API, and the run must not hold it in memory.
const MAX_BODY_BYTES = 16 * 1024 * 1024;
const READ_CHUNK_BYTES = 64 * 1024;

const DEFAULT_BASE = 'https://neptun.in.ua';

export function apiBase() {
    const base = GLib.getenv('AIR_RAID_MAP_API_BASE') || DEFAULT_BASE;
    return base.replace(/\/+$/, '');
}

// One run sends four requests to one host at the same time: two boundary files and
// two feeds. The Soup default of two connections for each host would queue two of them.
const MAX_CONNECTIONS_PER_HOST = 4;

// The PEM file of the system CAs. GnuTLS on Debian and Ubuntu uses this file as its default
// trust store. On Fedora it is the bundle that update-ca-trust extracts for TLS servers,
// and the default trust store is p11-kit, which costs about 60 ms of CPU in each run; the
// file costs about 6 ms (measured on Fedora with GnuTLS).
const SYSTEM_CA_FILE = '/etc/ssl/certs/ca-certificates.crt';

// base: the API base. Only an https session loads a CA file. The file becomes the default
// trust store of the process: glib-networking reads the default trust store when it
// creates a TLS connection, before Soup gives the connection the database of the session.
// Without a usable CA file (a missing or empty file), nothing changes.
export function createSession({timeout = 15, base = '', anchors = SYSTEM_CA_FILE} = {}) {
    const session = new Soup.Session({timeout, user_agent: `wayland-air-raid-map/${VERSION}`,
        max_conns_per_host: MAX_CONNECTIONS_PER_HOST});
    if (base.startsWith('https://')) {
        let database = null;
        try {
            database = Gio.TlsFileDatabase.new(anchors);
        } catch (e) {
            // The default trust store.
        }
        if (database) {
            Gio.TlsBackend.get_default().set_default_database(database);
            session.set_tls_database(database);
        }
    }
    return session;
}

// Every failure of getJson. The caller counts it as a failed request (spec 5.4,
// step 4), not as a run error. status is the HTTP status of the answer, or 0 if
// no answer came.
export class RequestError extends Error {
    constructor(message, status = 0) {
        super(message);
        this.name = 'RequestError';
        this.status = status;
    }
}

// The body of the answer, at most maxBytes. A Content-Length above maxBytes fails
// before the read.
async function readBody(msg, stream, maxBytes, cancellable) {
    const headers = msg.get_response_headers();
    if (headers.get_encoding() === Soup.Encoding.CONTENT_LENGTH && headers.get_content_length() > maxBytes)
        throw new RequestError('Response too large', msg.get_status());
    const chunks = [];
    let total = 0;
    for (;;) {
        const chunk = await stream.read_bytes_async(READ_CHUNK_BYTES, GLib.PRIORITY_DEFAULT, cancellable);
        const size = chunk.get_size();
        if (size === 0) break;
        total += size;
        if (total > maxBytes) throw new RequestError('Response too large', msg.get_status());
        chunks.push(chunk.toArray());
    }
    const body = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) {
        body.set(chunk, at);
        at += chunk.length;
    }
    return body;
}

// The session timeout is an idle timeout: a server that sends a byte now and
// then never hits it. deadlineMs limits the whole request (spec 5.4). A body above
// maxBytes is a failed request.
export async function getJson(session, url, {etag = null, deadlineMs = 15000, maxBytes = MAX_BODY_BYTES} = {}) {
    const msg = Soup.Message.new('GET', url);
    if (!msg) throw new RequestError('Invalid URL');
    if (etag) msg.get_request_headers().append('If-None-Match', etag);
    const cancellable = new Gio.Cancellable();
    let expired = false;
    const deadline = GLib.timeout_add(GLib.PRIORITY_DEFAULT, deadlineMs, () => {
        expired = true;
        cancellable.cancel();
        return GLib.SOURCE_REMOVE;
    });
    let bytes = null;
    try {
        const stream = await session.send_async(msg, GLib.PRIORITY_DEFAULT, cancellable);
        try {
            // Only a 200 answer has a body that the caller uses.
            if (msg.get_status() === 200) bytes = await readBody(msg, stream, maxBytes, cancellable);
        } finally {
            stream.close_async(GLib.PRIORITY_DEFAULT, null).catch(() => {});
        }
    } catch (e) {
        if (e instanceof RequestError) throw e;
        if (expired || (e instanceof GLib.Error && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.TIMED_OUT)))
            throw new RequestError('Network timeout');
        throw new RequestError(`Network error: ${e && e.message !== undefined ? e.message : e}`);
    } finally {
        if (!expired) GLib.source_remove(deadline);
    }
    const status = msg.get_status();
    if (status === 304) return {status: 304};
    if (status !== 200) throw new RequestError(`HTTP ${status}`, status);
    const responseEtag = msg.get_response_headers().get_one('ETag');
    let json;
    try {
        json = JSON.parse(new TextDecoder().decode(bytes));
    } catch (e) {
        throw new RequestError('Invalid JSON', status);
    }
    return {status: 200, json, etag: responseEtag};
}
