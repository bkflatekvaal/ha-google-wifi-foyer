"""Google Wifi Foyer integration."""

from __future__ import annotations

from pathlib import Path

from homeassistant.components.frontend import add_extra_js_url, remove_extra_js_url
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import CONF_EMAIL
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.typing import ConfigType

from .api import GoogleWifiFoyerApi
from .const import (
    CONF_ANDROID_ID,
    CONF_GROUP_ID,
    CONF_MASTER_TOKEN,
    CONF_NETWORK_NAME,
    DOMAIN,
    PLATFORMS,
)
from .coordinator import GoogleWifiFoyerCoordinator, access_point_display_name

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)
_CARD_FILE = Path(__file__).parent / "frontend" / "google-wifi-foyer-card.js"
_CARD_PATH = f"/{DOMAIN}/frontend/{_CARD_FILE.name}"
_CARD_URL = f"{_CARD_PATH}?v=4.2.1"
_CARD_ENTRIES = f"{DOMAIN}_card_entries"


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Expose only the public dashboard module, once per HA instance."""
    await hass.http.async_register_static_paths(
        [StaticPathConfig(_CARD_PATH, str(_CARD_FILE), cache_headers=False)]
    )
    hass.data[_CARD_ENTRIES] = set()
    return True


@callback
def _register_card(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Share one module URL across all loaded Google Wifi networks."""
    loaded: set[str] = hass.data[_CARD_ENTRIES]
    if entry.entry_id in loaded:
        return
    if not loaded:
        add_extra_js_url(hass, _CARD_URL)
    loaded.add(entry.entry_id)

    @callback
    def _remove_card() -> None:
        if entry.entry_id in loaded:
            loaded.remove(entry.entry_id)
            if not loaded:
                remove_extra_js_url(hass, _CARD_URL)

    entry.async_on_unload(_remove_card)


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Set up Google Wifi Foyer from a config entry."""
    api = GoogleWifiFoyerApi(
        hass=hass,
        session=async_get_clientsession(hass),
        email=entry.data[CONF_EMAIL],
        master_token=entry.data[CONF_MASTER_TOKEN],
        android_id=entry.data[CONF_ANDROID_ID],
    )

    coordinator = GoogleWifiFoyerCoordinator(hass, entry, api)
    await coordinator.async_config_entry_first_refresh()
    entry.runtime_data = coordinator

    _migrate_duplicated_tracker_entity_ids(hass, entry)
    _remove_retired_binary_sensors(hass, entry)
    _remove_deleted_family_entities(hass, entry, coordinator)

    device_registry = dr.async_get(hass)
    network_device = device_registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={(DOMAIN, entry.data[CONF_GROUP_ID])},
        name=entry.data[CONF_NETWORK_NAME],
        manufacturer="Google",
        model="Google Wifi network",
    )

    # Trackers used to create one device-registry entry per station. Remove those
    # legacy devices; the device_tracker entities remain available independently.
    # Preserve the legacy group/station identifier and scope cleanup to this entry.
    for station_id in coordinator.data:
        station_device = device_registry.async_get_device_by_identifier(
            (DOMAIN, f"{entry.data[CONF_GROUP_ID]}_{station_id}"),
            entry.entry_id,
        )
        if station_device is not None:
            device_registry.async_remove_device(station_device.id)

    for access_point_id, access_point in coordinator.access_points.items():
        device_registry.async_get_or_create(
            config_entry_id=entry.entry_id,
            identifiers={
                (DOMAIN, f"{entry.data[CONF_GROUP_ID]}_{access_point_id}")
            },
            name=access_point_display_name(access_point),
            manufacturer=access_point.get("manufacturer") or "Google",
            model=access_point.get("model") or "Google Wifi access point",
            serial_number=access_point.get("serial_number"),
            sw_version=access_point.get("firmware_version"),
            via_device_id=network_device.id,
        )

    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    _register_card(hass, entry)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Unload a config entry."""
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)


def _migrate_duplicated_tracker_entity_ids(
    hass: HomeAssistant, entry: ConfigEntry
) -> None:
    """Collapse legacy tracker IDs whose object ID was repeated exactly."""
    entity_registry = er.async_get(hass)

    for registry_entry in list(entity_registry.entities.values()):
        if (
            registry_entry.config_entry_id != entry.entry_id
            or registry_entry.platform != DOMAIN
            or not registry_entry.entity_id.startswith("device_tracker.")
        ):
            continue

        object_id = registry_entry.entity_id.removeprefix("device_tracker.")
        parts = object_id.split("_")
        midpoint = len(parts) // 2
        if len(parts) % 2 or parts[:midpoint] != parts[midpoint:]:
            continue

        new_entity_id = f"device_tracker.{'_'.join(parts[:midpoint])}"
        if entity_registry.async_get(new_entity_id) is not None:
            continue

        entity_registry.async_update_entity(
            registry_entry.entity_id, new_entity_id=new_entity_id
        )


def _remove_deleted_family_entities(
    hass: HomeAssistant,
    entry: ConfigEntry,
    coordinator: GoogleWifiFoyerCoordinator,
) -> None:
    """Remove entities belonging to Family Wi-Fi groups deleted in Google Home."""
    entity_registry = er.async_get(hass)
    group_id = entry.data[CONF_GROUP_ID]
    valid_unique_ids = {
        f"{group_id}_family_{family_id}_{suffix}"
        for family_id in coordinator.family_groups
        for suffix in ("paused", "connected_clients", "content_filter")
    }
    family_prefix = f"{group_id}_family_"

    for registry_entry in list(entity_registry.entities.values()):
        if (
            registry_entry.config_entry_id == entry.entry_id
            and registry_entry.platform == DOMAIN
            and registry_entry.unique_id.startswith(family_prefix)
            and registry_entry.unique_id not in valid_unique_ids
        ):
            entity_registry.async_remove(registry_entry.entity_id)


def _remove_retired_binary_sensors(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Remove read-only entities replaced by writable switches."""
    entity_registry = er.async_get(hass)
    group_id = entry.data[CONF_GROUP_ID]
    guest_unique_id = f"{group_id}_guest_network"
    family_prefix = f"{group_id}_family_"

    for registry_entry in list(entity_registry.entities.values()):
        if (
            registry_entry.config_entry_id == entry.entry_id
            and registry_entry.platform == DOMAIN
            and registry_entry.entity_id.startswith("binary_sensor.")
            and (
                registry_entry.unique_id == guest_unique_id
                or (
                    registry_entry.unique_id.startswith(family_prefix)
                    and registry_entry.unique_id.endswith("_paused")
                )
            )
        ):
            entity_registry.async_remove(registry_entry.entity_id)
