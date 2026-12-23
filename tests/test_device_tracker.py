"""Regression tests for Foyer station trackers."""

from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock

from homeassistant.core import HomeAssistant
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.entity_registry import EntityRegistry

from custom_components.google_wifi_foyer.const import CONF_GROUP_ID, DOMAIN
from custom_components.google_wifi_foyer.device_tracker import (
    GoogleWifiFoyerStationTracker,
)

MAC = "aa:bb:cc:dd:ee:ff"


class StationTrackerTests(IsolatedAsyncioTestCase):
    def setUp(self):
        self.station = {"macAddress": " AA-BB-CC-DD-EE-FF ", "friendlyName": " Office "}
        self.coordinator = SimpleNamespace(data={"station": self.station})
        self.tracker = GoogleWifiFoyerStationTracker(
            self.coordinator, SimpleNamespace(data={CONF_GROUP_ID: "group"}), "station"
        )

    async def test_existing_entity_id(self):
        with TemporaryDirectory() as config_dir:
            hass = HomeAssistant(config_dir)
            hass.config_entries = SimpleNamespace(async_wait_initialized=AsyncMock())
            dr.async_setup(hass)
            await dr.async_load(hass, load_empty=True)
            registry = EntityRegistry(hass)
            await registry.async_load(load_empty=True)
            registry.async_get_or_create(
                "device_tracker", DOMAIN, MAC, suggested_object_id="custom_phone"
            )
            self.assertFalse(self.tracker.has_entity_name)
            self.assertTrue(self.tracker.entity_registry_enabled_default)
            entry = registry.async_get_or_create(
                "device_tracker",
                DOMAIN,
                self.tracker.unique_id,
                suggested_object_id=self.tracker.name,
            )
            self.assertEqual(entry.entity_id, "device_tracker.custom_phone")

    def test_device_connection_and_names(self):
        self.station.update(automaticFriendlyName="Tablet", dhcpHostname="tablet-1")
        for key, expected in (
            ("friendlyName", "Office"),
            ("automaticFriendlyName", "Tablet"),
            ("dhcpHostname", "tablet-1"),
            ("macAddress", MAC),
        ):
            with self.subTest(key=key):
                self.assertEqual(self.tracker.name, expected)
                self.assertEqual(self.tracker.hostname, expected)
                self.assertEqual(
                    self.tracker.device_info,
                    dr.DeviceInfo(
                        connections={(dr.CONNECTION_NETWORK_MAC, MAC)}, name=expected
                    ),
                )
            self.station[key] = "Unnamed device"

    def test_missing_invalid_and_fallback_mac(self):
        self.station.clear()
        self.assertEqual(self.tracker.device_info, dr.DeviceInfo())
        self.assertEqual(self.tracker.name, "Unnamed device")
        self.assertIsNone(self.tracker.hostname)
        self.station["macAddress"] = "invalid"
        self.assertEqual(self.tracker.device_info, dr.DeviceInfo())
        self.station["mac"] = "AABBCCDDEEFF"
        self.assertEqual(
            self.tracker.device_info,
            dr.DeviceInfo(connections={(dr.CONNECTION_NETWORK_MAC, MAC)}, name=MAC),
        )

    def test_presence_follows_coordinator(self):
        for connected, expected in (
            (True, "home"),
            (False, "not_home"),
            ("true", "not_home"),
        ):
            self.station["connected"] = connected
            self.assertEqual(self.tracker.state, expected)
        self.coordinator.data.clear()
        self.assertEqual(self.tracker.state, "not_home")
        self.assertEqual(self.tracker.device_info, dr.DeviceInfo())
