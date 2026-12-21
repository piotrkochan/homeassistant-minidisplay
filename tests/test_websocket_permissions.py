"""Exercise registered Mini Display commands through Home Assistant's WebSocket API."""

import asyncio
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

from homeassistant.components import websocket_api

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from custom_components import mini_display as module


# Valid command envelopes so the dispatcher reaches the permission check.
COMMANDS = {
    "mini_display/displays": {},
    "mini_display/data": {"config_entry_id": "display"},
    "mini_display/weather": {"card": {"source": "weather.home"}},
    "mini_display/scenes": {},
    "mini_display/dashboard/get": {"config_entry_id": "display"},
    "mini_display/dashboard/set": {"config_entry_id": "display", "dashboard": {}},
    "mini_display/assets": {"config_entry_id": "display"},
    "mini_display/asset/upload": {
        "config_entry_id": "display", "asset_id": "1234567890abcdef",
        "name": "image", "width": 1, "height": 1, "data": "", "preview": "",
    },
    "mini_display/asset/delete": {
        "config_entry_id": "display", "asset_id": "1234567890abcdef",
    },
    "mini_display/scene/create": {"name": "New scene"},
    "mini_display/scene/duplicate": {"source_scene_id": "default"},
    "mini_display/scene/rename": {"scene_id": "default", "name": "Renamed"},
    "mini_display/scene/default": {"scene_id": "default"},
    "mini_display/scene/delete": {"scene_id": "default"},
    "mini_display/scene/activate": {"config_entry_id": "display", "scene_id": "default"},
    "mini_display/scene/preview/start": {"config_entry_id": "display", "scene_id": "default"},
    "mini_display/scene/preview/stop": {"config_entry_id": "display"},
    "mini_display/page/show": {"config_entry_id": "display", "page_id": "page_1"},
}


class WebSocketPermissionsTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.frontend = Path(directory.name)
        self.panel = self.frontend / "mini-display-panel.js"
        self.panel.write_bytes(b"// test panel")
        self.tasks = []
        self.hass = SimpleNamespace(
            data={},
            http=SimpleNamespace(async_register_static_paths=AsyncMock()),
            async_add_executor_job=AsyncMock(side_effect=asyncio.to_thread),
            async_create_background_task=Mock(side_effect=self.schedule_handler),
            config_entries=SimpleNamespace(async_entries=Mock(return_value=[])),
        )
        self.register_panel = AsyncMock()
        with (
            patch.object(module, "FRONTEND_DIR", self.frontend),
            patch.object(module, "async_register_notification_services"),
            patch.object(module.panel_custom, "async_register_panel", self.register_panel),
        ):
            self.assertTrue(await module.async_setup(self.hass, {}))

    def schedule_handler(self, coroutine, name, **kwargs):
        task = asyncio.create_task(coroutine, name=name)
        self.tasks.append(task)
        return task

    def connection(self, is_admin):
        messages = []
        user = SimpleNamespace(is_admin=is_admin, name="Test user", id="test")
        connection = websocket_api.ActiveConnection(
            Mock(), self.hass, messages.append, user, None, None,
        )
        return connection, messages

    @staticmethod
    def decoded(message):
        return json.loads(message) if isinstance(message, (bytes, str)) else message

    async def test_every_registered_command_rejects_non_admin(self):
        self.assertEqual(set(self.hass.data[websocket_api.DOMAIN]), set(COMMANDS))
        connection, messages = self.connection(is_admin=False)
        for index, (command, fields) in enumerate(COMMANDS.items(), start=1):
            with self.subTest(command=command):
                connection.async_handle({"id": index, "type": command, **fields})
                reply = self.decoded(messages[-1])
                self.assertEqual(reply["id"], index)
                self.assertFalse(reply["success"])
                self.assertEqual(reply["error"]["code"], "unauthorized")
        self.hass.async_create_background_task.assert_not_called()
        self.assertEqual(len(messages), len(COMMANDS))

    async def test_admin_can_read_displays_and_show_page(self):
        client = SimpleNamespace(async_set_page=AsyncMock())
        self.hass.data[module.DOMAIN]["display"] = {
            "coordinator": SimpleNamespace(client=client),
        }
        connection, messages = self.connection(is_admin=True)
        connection.async_handle({"id": 1, "type": "mini_display/displays"})
        connection.async_handle({"id": 2, "type": "mini_display/page/show", **COMMANDS["mini_display/page/show"]})
        await asyncio.gather(*self.tasks)
        replies = {reply["id"]: reply for reply in map(self.decoded, messages)}
        self.assertTrue(replies[1]["success"])
        self.assertEqual(replies[1]["result"], [])
        self.assertTrue(replies[2]["success"])
        client.async_set_page.assert_awaited_once_with("page_1")

    async def test_display_list_excludes_ignored_and_disabled_entries(self):
        configured = SimpleNamespace(entry_id="display", title="Display")
        ignored = SimpleNamespace(entry_id="ignored", title="Ignored discovery")
        disabled = SimpleNamespace(entry_id="disabled", title="Disabled display")

        def entries(domain, include_ignore=True, include_disabled=True):
            self.assertEqual(domain, module.DOMAIN)
            return [configured] + ([ignored] if include_ignore else []) + (
                [disabled] if include_disabled else []
            )

        self.hass.config_entries.async_entries.side_effect = entries
        connection, messages = self.connection(is_admin=True)
        connection.async_handle({"id": 1, "type": "mini_display/displays"})
        await asyncio.gather(*self.tasks)
        reply = self.decoded(messages[-1])
        self.assertTrue(reply["success"])
        self.assertEqual(
            [display["config_entry_id"] for display in reply["result"]],
            ["display"],
        )

    async def test_panel_filesystem_operations_run_in_executor(self):
        calls = self.hass.async_add_executor_job.await_args_list
        self.assertEqual(
            [(call.args[0].__name__, call.args[0].__self__) for call in calls],
            [("exists", self.panel), ("read_bytes", self.panel)],
        )
        self.register_panel.assert_awaited_once()
        self.assertTrue(self.register_panel.await_args.kwargs["require_admin"])
        self.hass.http.async_register_static_paths.assert_awaited_once()

    async def test_missing_panel_still_registers_websocket_commands(self):
        missing = self.frontend / "missing"
        self.hass.data.pop(websocket_api.DOMAIN)
        self.hass.http.async_register_static_paths.reset_mock()
        self.register_panel.reset_mock()
        with (
            patch.object(module, "FRONTEND_DIR", missing),
            patch.object(module, "async_register_notification_services"),
            patch.object(module.panel_custom, "async_register_panel", self.register_panel),
        ):
            self.assertTrue(await module.async_setup(self.hass, {}))
        self.hass.http.async_register_static_paths.assert_not_awaited()
        self.register_panel.assert_not_awaited()
        self.assertEqual(set(self.hass.data[websocket_api.DOMAIN]), set(COMMANDS))


if __name__ == "__main__":
    unittest.main()
