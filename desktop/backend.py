"""Private desktop transport. Agent execution and persistence stay in WebUI."""
import json
import os
import secrets
import site
import socket
import sys
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parent
if (ROOT / 'packages').is_dir():
    # Process the bundled wheels' .pth files, in particular pywin32's
    # DLL and win32/lib setup required by the MCP stdio transport.
    site.addsitedir(str(ROOT / 'packages'))
os.environ['MS_AGENT_WEBUI_INSTALLED'] = '1'
os.environ['MS_AGENT_MODEL_CATALOG'] = 'local'

import uvicorn
from starlette.requests import Request
from starlette.responses import Response

from app.main import app

# Settings are loaded. Keep login credentials out of tool subprocesses.
os.environ.pop('MS_AGENT_WEBUI_PASSWORD', None)


class PrivateAPI:
    def __init__(self):
        self.token = secrets.token_hex(32)

    async def __call__(self, scope, receive, send):
        if scope['type'] == 'http':
            value = Request(scope).cookies.get('msa_desktop', '')
            if not secrets.compare_digest(value.encode(), self.token.encode()):
                await Response(status_code=403)(scope, receive, send)
                return
        await app(scope, receive, send)


def serve():
    api = PrivateAPI()
    config = uvicorn.Config(api, access_log=False, ws='none', log_level='warning',
                            timeout_graceful_shutdown=5)

    class DesktopServer(uvicorn.Server):
        async def startup(self, sockets=None):
            await super().startup(sockets=sockets)
            if self.started and not self.should_exit:
                # Private pipe only. Never put credentials in argv or env.
                print('MS_AGENT_READY ' + json.dumps(dict(
                    port=sock.getsockname()[1], token=api.token)), flush=True)

    server = DesktopServer(config)

    # The pipe closes on both normal quit and a main-process crash. Read a
    # single byte with os.read so finalization never contends for buffered IO.
    def watch_parent():
        try:
            os.read(0, 1)
        finally:
            server.should_exit = True

    threading.Thread(target=watch_parent, daemon=True).start()
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        server.run(sockets=[sock])


if __name__ == '__main__':
    if sys.argv[1:] == ['--check']:
        from app.backends.ms_agent import mcp_health
        from ms_agent.version import __version__
        assert mcp_health.MCPClient
        print(f'MS-Agent {__version__} desktop imports OK')
    else:
        serve()
