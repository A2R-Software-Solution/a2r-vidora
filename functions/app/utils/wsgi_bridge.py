"""Runs the ASGI app behind the WSGI server that Cloud Functions gives us.

Every request runs in its own thread and event loop. An ordinary response is
collected and returned whole once the app has finished. Only text/event-stream
is passed on chunk by chunk while the app is still running.
"""
from __future__ import annotations

import asyncio
import contextvars
import queue
import select
import socket
import threading

# Chunks the app may produce ahead of a slow client before it has to wait.
_MAX_WAITING_CHUNKS = 32
# How often to look for a client that left while there is nothing to write.
# Short, because a model's first word can arrive in well under a second.
_PROBE_SECONDS = 0.2
# How long a stream may go on after its client left before it is cancelled. The
# chat finishes and saves its answer in that time: groq_client allows 45 s for one.
_CLOSE_GRACE_SECONDS = 55.0


def run_asgi(app, environ, start_response):
    """WSGI callable for `app`; errors the app raises reach the WSGI server."""
    body = environ["wsgi.input"].read(int(environ.get("CONTENT_LENGTH") or 0))
    # A closed client connection can only be seen on the server's own socket.
    sock = environ.get("gunicorn.socket") or environ.get("werkzeug.socket")
    return _Exchange(app, _http_scope(environ), body, sock).respond(start_response)


def _http_scope(environ) -> dict:
    headers = [(k[5:].replace("_", "-").lower().encode(), v.encode())
               for k, v in environ.items() if k.startswith("HTTP_")]
    for key, name in (("CONTENT_TYPE", b"content-type"), ("CONTENT_LENGTH", b"content-length")):
        if environ.get(key):
            headers.append((name, environ[key].encode()))
    return {
        "type": "http",
        # 2.3: StreamingResponse listens for http.disconnect while it streams.
        "asgi": {"version": "3.0", "spec_version": "2.3"},
        "http_version": "1.1",
        "method": environ["REQUEST_METHOD"],
        "scheme": environ.get("wsgi.url_scheme", "https"),
        "path": environ.get("PATH_INFO", ""),
        "raw_path": environ.get("PATH_INFO", "").encode("utf-8"),
        "query_string": environ.get("QUERY_STRING", "").encode("utf-8"),
        "root_path": "",
        "headers": headers,
        "client": (environ.get("REMOTE_ADDR", ""), 0),
        "server": (environ.get("SERVER_NAME", ""), int(environ.get("SERVER_PORT") or 0)),
    }


def _client_left(sock) -> bool:
    if sock is None:
        return False
    try:
        readable, _, _ = select.select([sock], [], [], 0)
        return bool(readable) and sock.recv(1, socket.MSG_PEEK) == b""
    except ConnectionError:
        return True
    except (OSError, ValueError):
        return False


class _Exchange:
    """One request. Methods starting with _app run in the app's thread, the
    rest in the server's; they share only the queue and _on_loop callbacks."""

    def __init__(self, app, scope: dict, body: bytes, sock) -> None:
        self._app, self._scope, self._body, self._sock = app, scope, body, sock
        self._events: queue.SimpleQueue = queue.SimpleQueue()  # ("start"|"body"|"end", value)
        self._status, self._headers, self._parts = 200, [], []
        self._streaming = self._body_read = self._left = self._ended = False
        self._loop: asyncio.AbstractEventLoop | None = None
        self._thread = threading.Thread(
            target=contextvars.copy_context().run, args=(self._app_thread,), name="asgi-request", daemon=True)

    # -- app side

    def _app_thread(self) -> None:
        error = None
        try:
            asyncio.run(self._app_main())
        except BaseException as exc:  # handed over, and raised again in the server's thread
            error = exc
        self._events.put(("end", error))

    async def _app_main(self) -> None:
        self._task = asyncio.current_task()
        self._disconnected = asyncio.Event()
        self._room = asyncio.Semaphore(_MAX_WAITING_CHUNKS)
        self._loop = asyncio.get_running_loop()
        if self._left:  # left before there was a loop to tell
            self._disconnected.set()
        await self._app(self._scope, self._app_receive, self._app_send)

    async def _app_receive(self) -> dict:
        if not self._body_read:
            self._body_read = True
            return {"type": "http.request", "body": self._body, "more_body": False}
        await self._disconnected.wait()
        return {"type": "http.disconnect"}

    async def _app_send(self, message: dict) -> None:
        if message["type"] == "http.response.start":
            self._status, self._headers = message["status"], list(message.get("headers", []))
            self._streaming = any(name.lower() == b"content-type" and value.startswith(b"text/event-stream")
                                  for name, value in self._headers)
            if self._streaming:
                self._events.put(("start", None))
        elif message["type"] == "http.response.body":
            chunk = message.get("body", b"")
            if not self._streaming:
                self._parts.append(chunk)
            elif chunk and not self._disconnected.is_set():
                await self._room.acquire()
                if not self._disconnected.is_set():
                    self._events.put(("body", bytes(chunk)))
            if not message.get("more_body", False):
                self._disconnected.set()  # complete: receive() has nothing more to wait for

    # -- server side

    def respond(self, start_response):
        self._thread.start()
        try:
            kind, error = self._next_event()
        except BaseException:  # e.g. the server's own request timeout
            self.close()
            raise
        if kind == "end":
            self._thread.join()
            if error is not None:
                raise error
        start_response(f"{self._status} OK", [(k.decode(), v.decode()) for k, v in self._headers])
        return self if kind == "start" else [b"".join(self._parts)]

    def __iter__(self):
        return self

    def __next__(self) -> bytes:
        if self._ended:
            raise StopIteration
        kind, value = self._next_event()
        if kind == "body":
            self._on_loop(self._room.release)
            return value
        self._ended = True
        if value is not None:
            raise value  # the server drops the connection, so the client sees a cut-off response
        raise StopIteration

    def close(self) -> None:
        """Called by the server after the last chunk, or early when the client left."""
        if self._thread.is_alive():
            self._disconnect()
            # Waiting keeps the instance's CPU on while the app finishes.
            self._thread.join(_CLOSE_GRACE_SECONDS)
            if self._thread.is_alive() and self._loop is not None:
                self._on_loop(self._task.cancel)

    def _next_event(self):
        while True:
            try:
                return self._events.get(timeout=_PROBE_SECONDS)
            except queue.Empty:
                if not self._left and _client_left(self._sock):
                    self._disconnect()

    def _disconnect(self) -> None:
        self._left = True
        if self._loop is not None:
            self._on_loop(self._disconnected.set)
            self._on_loop(self._room.release)  # a send() waiting for room must wake up

    def _on_loop(self, callback) -> None:
        try:
            self._loop.call_soon_threadsafe(callback)
        except RuntimeError:
            pass  # the loop has already closed: the app is done
