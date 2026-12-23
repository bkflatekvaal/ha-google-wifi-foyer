"""Device tracker platform for Google Wifi Foyer."""

from __future__ import annotations

import re
from typing import Any

from homeassistant.components.device_tracker import ScannerEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.device_registry import (
    CONNECTION_NETWORK_MAC,
    DeviceInfo,
    format_mac,
)
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import CONF_GROUP_ID
from .coordinator import (
    GoogleWifiFoyerCoordinator,
    blocking_policy_is_active,
    prioritized_station_is_active,
    station_is_guest,
)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: ConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up station trackers."""
    coordinator: GoogleWifiFoyerCoordinator = entry.runtime_data
    known_ids: set[str] = set()

    @callback
    def _add_new_entities() -> None:
        new_ids = set(coordinator.data) - known_ids
        if not new_ids:
            return

        entities = [
            GoogleWifiFoyerStationTracker(coordinator, entry, station_id)
            for station_id in sorted(new_ids)
        ]
        known_ids.update(new_ids)
        async_add_entities(entities)

    _add_new_entities()
    entry.async_on_unload(coordinator.async_add_listener(_add_new_entities))


class GoogleWifiFoyerStationTracker(
    CoordinatorEntity[GoogleWifiFoyerCoordinator],
    ScannerEntity,
):
    """Presence tracker for one Foyer station."""

    # The tracker name already includes the full station name. Keep it standalone
    # to avoid duplicated names and entity IDs such as ``epaperap_epaperap``.
    _attr_has_entity_name = False

    def __init__(
        self,
        coordinator: GoogleWifiFoyerCoordinator,
        entry: ConfigEntry,
        station_id: str,
    ) -> None:
        super().__init__(coordinator)
        self._station_id = station_id
        self._attr_unique_id = f"{entry.data[CONF_GROUP_ID]}_{station_id}"

    @property
    def _station(self) -> dict[str, Any]:
        return self.coordinator.data.get(self._station_id, {})

    @property
    def _station_name(self) -> str:
        station = self._station
        for key in ("friendlyName", "automaticFriendlyName", "dhcpHostname"):
            value = station.get(key)
            if isinstance(value, str):
                value = value.strip()
                if value and value != "Unnamed device":
                    return value
        return _station_mac(station) or "Unnamed device"

    @property
    def name(self) -> str:
        """Return current friendly name."""
        return self._station_name

    @property
    def is_connected(self) -> bool:
        """Return whether the station is connected."""
        return self._station.get("connected") is True

    @property
    def entity_registry_enabled_default(self) -> bool:
        """Keep all stations enabled until the user disables unwanted ones."""
        return True

    @property
    def ip_address(self) -> str | None:
        """Return current IP address reported by Google."""
        value = self._station.get("ipAddress")
        if isinstance(value, str) and value:
            return value

        values = self._station.get("ipAddresses")
        if isinstance(values, list):
            for item in values:
                if isinstance(item, str) and item:
                    return item
        return None

    @property
    def hostname(self) -> str | None:
        """Return the preferred Google Wifi name for scanner device naming."""
        # ScannerEntity uses hostname to name devices linked by MAC address.
        # Use the same priority as the tracker name to keep both consistent.
        name = self._station_name
        return name if name != "Unnamed device" else None

    @property
    def mac_address(self) -> str | None:
        """Return the normalized MAC address reported by sensitive info."""
        return _station_mac(self._station)

    @property
    def device_info(self) -> DeviceInfo:
        """Link the tracker to its station using the normalized MAC."""
        if (mac := self.mac_address) is None:
            return DeviceInfo()
        return DeviceInfo(
            connections={(CONNECTION_NETWORK_MAC, mac)},
            name=self._station_name,
        )

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return useful Foyer metadata."""
        station = self._station
        status = station.get("status")
        last_seen = station.get("lastSeen")
        access_point = self.coordinator.access_points.get(station.get("apId"), {})
        family_groups = [
            family
            for family in self.coordinator.family_groups.values()
            if self._station_id in family.get("member_ids", [])
        ]
        station_policy = self.coordinator.station_policies.get(self._station_id)
        active_family_policy = next(
            (
                family.get("blocking_policy")
                for family in family_groups
                if blocking_policy_is_active(family.get("blocking_policy"))
            ),
            None,
        )
        active_policy = (
            station_policy
            if blocking_policy_is_active(station_policy)
            else active_family_policy
        )
        priority = self.coordinator.prioritized_station
        is_prioritized = (
            isinstance(priority, dict)
            and prioritized_station_is_active(priority)
            and priority.get("station_id") == self._station_id
        )
        static_ip_address = self.coordinator.dhcp_reservations.get(
            self._station_id
        ) or _string_or_none(station.get("staticIpAddress"))

        attrs: dict[str, Any] = {
            "google_wifi_name": self._station_name,
            "connection_type": _human_connection_type(station.get("connectionType")),
            "wireless_band": _human_wireless_band(station.get("wirelessBand")),
            "access_point_id": station.get("apId"),
            "friendly_type": station.get("friendlyType"),
            "manufacturer": station.get("curatedOuiName"),
            "station_type": station.get("stationType"),
            "wireless_capability": station.get("wirelessCap"),
            "rx_spatial_streams": station.get("numberOfRxSpatialStream"),
            "ipv6_addresses": station.get("ipv6Addresses"),
            "access_point_name": access_point.get("name")
            or access_point.get("room_name"),
            "access_point_ip_address": access_point.get("ip_address"),
            "access_point_room": access_point.get("room_name"),
            "family_groups": [family["name"] for family in family_groups],
            "internet_paused": active_policy is not None,
            "prioritized": is_prioritized,
            "guest_network": station_is_guest(station),
            "static_ip_address": static_ip_address,
        }

        if isinstance(active_policy, dict):
            attrs["pause_expires_at"] = active_policy.get("expiry_timestamp")
        if is_prioritized and isinstance(priority, dict):
            attrs["prioritization_ends_at"] = priority.get("ends_at")

        if isinstance(status, dict):
            attrs["foyer_status"] = status.get("type")

        if isinstance(last_seen, str):
            attrs["last_seen"] = last_seen

        return {key: value for key, value in attrs.items() if value is not None}


def _string_or_none(value: Any) -> str | None:
    return value if isinstance(value, str) and value else None


def _station_mac(station: dict[str, Any]) -> str | None:
    """Return a normalized MAC address when Google provides one."""
    for key in ("macAddress", "mac"):
        value = station.get(key)
        if not isinstance(value, str):
            continue

        normalized = format_mac(value.strip())
        if re.fullmatch(r"(?:[0-9a-f]{2}:){5}[0-9a-f]{2}", normalized):
            return normalized

    return None


def _human_connection_type(value: Any) -> str | None:
    if value == "WIRELESS":
        return "Wireless"
    if value == "WIRED":
        return "Wired"
    return _string_or_none(value)


def _human_wireless_band(value: Any) -> str | None:
    mapping = {
        "BAND_2400_MHZ": "2.4 GHz",
        "BAND_5000_MHZ": "5 GHz",
        "BAND_6000_MHZ": "6 GHz",
        "NOT_APPLICABLE": None,
    }
    if value in mapping:
        return mapping[value]
    return _string_or_none(value)
