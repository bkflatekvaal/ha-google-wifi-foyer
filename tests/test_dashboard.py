"""Lifecycle tests for the bundled dashboard module."""

from pathlib import Path
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, Mock

from homeassistant.components.frontend import DATA_EXTRA_MODULE_URL, UrlManager

from custom_components import google_wifi_foyer as foyer


class DashboardRegistrationTests(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.change = Mock()
        self.modules = UrlManager(self.change, ["/unrelated.js"])
        self.http = AsyncMock()
        self.hass = SimpleNamespace(
            http=self.http, data={DATA_EXTRA_MODULE_URL: self.modules}
        )
        await foyer.async_setup(self.hass, {})

    async def test_only_card_file_is_served(self):
        self.http.async_register_static_paths.assert_awaited_once()
        (route,) = self.http.async_register_static_paths.await_args.args[0]
        self.assertEqual(route.url_path, foyer._CARD_URL.split("?")[0])
        self.assertTrue(Path(route.path).is_file())
        self.assertEqual(Path(route.path).name, "google-wifi-foyer-card.js")
        self.assertFalse(route.cache_headers)
        self.change.assert_not_called()

    async def test_networks_share_module_until_last_unload(self):
        first, second = Mock(entry_id="one"), Mock(entry_id="two")
        for entry in (first, first, second):
            foyer._register_card(self.hass, entry)
        first.async_on_unload.assert_called_once()
        self.change.assert_called_once_with("added", foyer._CARD_URL)
        first.async_on_unload.call_args.args[0]()
        self.assertIn(foyer._CARD_URL, self.modules.urls)
        second.async_on_unload.call_args.args[0]()
        self.assertEqual(self.modules.urls, {"/unrelated.js"})
        self.change.assert_called_with("removed", foyer._CARD_URL)
        foyer._register_card(self.hass, first)
        self.assertIn(foyer._CARD_URL, self.modules.urls)
