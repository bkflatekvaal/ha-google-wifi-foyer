"""Shared identity and display information for Foyer clients."""

import re
from typing import Any

from homeassistant.helpers.device_registry import (
    CONNECTION_NETWORK_MAC,
    DeviceInfo,
    format_mac,
)


def station_mac(station: dict[str, Any]) -> str | None:
    """Return a normalized MAC address when Google provides one."""
    for key in ("macAddress", "mac"):
        value = station.get(key)
        if not isinstance(value, str):
            continue

        normalized = format_mac(value.strip())
        if re.fullmatch(r"(?:[0-9a-f]{2}:){5}[0-9a-f]{2}", normalized):
            return normalized

    return None


def station_name(station: dict[str, Any]) -> str:
    """Return the preferred station name, falling back to its MAC."""
    for key in ("friendlyName", "automaticFriendlyName", "dhcpHostname"):
        value = station.get(key)
        if isinstance(value, str):
            value = value.strip()
            if value and value != "Unnamed device":
                return value
    return station_mac(station) or "Unnamed device"


def station_device_info(station: dict[str, Any]) -> DeviceInfo:
    """Link station entities by MAC when available."""
    if (mac := station_mac(station)) is None:
        return DeviceInfo()
    return DeviceInfo(
        connections={(CONNECTION_NETWORK_MAC, mac)},
        name=station_name(station),
    )
