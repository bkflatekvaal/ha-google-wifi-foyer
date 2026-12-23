"""Individual station controls and Foyer request contract."""

from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, Mock

from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.device_registry import DeviceInfo

from custom_components.google_wifi_foyer.api import (
    GoogleWifiFoyerApi,
    GoogleWifiFoyerAuthError,
)
from custom_components.google_wifi_foyer.const import CONF_GROUP_ID
from custom_components.google_wifi_foyer.coordinator import _safe_family_wifi
from custom_components.google_wifi_foyer.device_tracker import (
    GoogleWifiFoyerStationTracker,
)
from custom_components.google_wifi_foyer.switch import (
    GoogleWifiFoyerStationPausedSwitch,
    async_setup_entry,
)

PATH = "/v2/groups/home/stationBlocking?prettyPrint=false"


class StationPauseTests(IsolatedAsyncioTestCase):
    def setUp(self):
        api = GoogleWifiFoyerApi(Mock(), Mock(), "test", "token", "android")
        self.put = api._async_put_json = AsyncMock(
            return_value={"operation": {"operationState": "CREATED"}}
        )
        self.client = {
            "friendlyName": " Phone ",
            "mac": "AABBCCDDEEFF",
            "connected": True,
        }
        self.coordinator = SimpleNamespace(
            api=api,
            data={"client": self.client},
            last_update_success=True,
            station_policies={},
            family_groups={},
            access_points={},
            prioritized_station=None,
            dhcp_reservations={},
            async_request_refresh=AsyncMock(),
            async_add_listener=Mock(),
        )
        self.entry = SimpleNamespace(
            data={CONF_GROUP_ID: "home"},
            runtime_data=self.coordinator,
            async_on_unload=Mock(),
        )
        self.switch = GoogleWifiFoyerStationPausedSwitch(
            self.coordinator, self.entry, "client"
        )
        self.tracker = GoogleWifiFoyerStationTracker(
            self.coordinator, self.entry, "client"
        )

    def test_identity_and_defaults(self):
        self.assertFalse(self.switch.entity_registry_enabled_default)
        self.assertEqual(self.switch.unique_id, "home_station_client_paused")
        self.assertEqual(self.switch.name, "Phone internet paused")
        self.assertEqual(self.switch.device_info, self.tracker.device_info)
        del self.client["mac"]
        self.assertEqual(self.switch.device_info, DeviceInfo())
        self.assertTrue(self.switch.available)

    async def test_discovery_and_reappearance(self):
        entities = []
        self.coordinator.family_groups["kids"] = {}
        await async_setup_entry(Mock(), self.entry, entities.extend)
        update = self.coordinator.async_add_listener.call_args.args[0]
        self.coordinator.data.clear()
        update()
        self.assertFalse(entities[-1].available)
        self.coordinator.data.update(client=self.client, tablet={})
        update()
        update()
        self.assertTrue(entities[2].available)
        self.assertEqual(
            [entity.unique_id for entity in entities],
            [
                "home_guest_network",
                "home_family_kids_paused",
                "home_station_client_paused",
                "home_station_tablet_paused",
            ],
        )

    async def test_pause_and_resume_follow_reported_policy_without_station_sets(self):
        await self.switch.async_turn_on()
        self.put.assert_awaited_once_with(
            PATH, {"blocked": "true", "stationId": "client"}
        )
        self.assertFalse(self.switch.is_on)
        policy = {"expiryTimestamp": "1970-01-01T00:00:00Z"}
        group = {
            "groupSettings": {
                "familyHubSettings": {
                    "stationPolicies": [
                        {"stationId": "client", "blockingPolicy": policy}
                    ]
                }
            }
        }
        _, self.coordinator.station_policies = _safe_family_wifi(group)
        self.assertTrue(self.switch.is_on)
        await self.switch.async_turn_off()
        self.put.assert_awaited_with(PATH, {"blocked": "false", "stationId": "client"})
        self.assertEqual(self.coordinator.async_request_refresh.await_count, 2)
        self.assertTrue(self.switch.is_on)
        policy["creationTimestamp"] = policy["expiryTimestamp"]
        _, self.coordinator.station_policies = _safe_family_wifi(group)
        self.assertFalse(self.switch.is_on)

    async def test_group_pause_survives_individual_resume(self):
        self.coordinator.family_groups["kids"] = {
            "name": "Kids",
            "member_ids": ["client"],
            "blocking_policy": {},
        }
        self.coordinator.station_policies["client"] = {}
        await self.switch.async_turn_off()
        self.put.assert_awaited_once_with(
            PATH, {"blocked": "false", "stationId": "client"}
        )
        self.coordinator.station_policies.clear()
        self.assertFalse(self.switch.is_on)
        self.assertTrue(self.tracker.extra_state_attributes["internet_paused"])
        self.assertEqual(self.tracker.state, "home")
        await self.coordinator.api.async_set_family_paused("home", "kids", False)
        self.put.assert_awaited_with(PATH, {"blocked": False, "stationSetId": ["kids"]})

    async def test_unavailable_station_never_sends_request(self):
        self.coordinator.last_update_success = False
        with self.assertRaises(HomeAssistantError):
            await self.switch.async_turn_on()
        self.coordinator.last_update_success = True
        self.coordinator.data.clear()
        with self.assertRaises(HomeAssistantError):
            await self.switch.async_turn_off()
        self.put.assert_not_awaited()

    async def test_errors_do_not_fake_success(self):
        self.put.side_effect = [
            {},
            {"operation": {"operationState": "FAILED"}},
            GoogleWifiFoyerAuthError("denied"),
        ]
        for _ in range(3):
            with self.assertRaises(HomeAssistantError):
                await self.switch.async_turn_on()
            self.assertFalse(self.switch.is_on)
        self.coordinator.async_request_refresh.assert_not_awaited()
