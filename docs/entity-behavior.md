# Device trackers and sensors

Google's station API reports current clients with `connected: true`. Offline clients
are normally returned with `status.type = STATION_OFFLINE` and a `lastSeen` timestamp.

All stations returned by Google are created as device trackers, including old/offline
stations. Trackers and individual pause switches share a device when Google
provides a valid MAC address. Otherwise they remain standalone entities.
Disable unwanted entities in Home Assistant's entity registry.

Tracker names and the name supplied to Home Assistant for linked devices use the
same priority:

1. Google Wifi friendly name (`friendlyName`)
2. Google's automatic friendly name (`automaticFriendlyName`)
3. DHCP hostname (`dhcpHostname`)
4. MAC address

Empty names and the placeholder `Unnamed device` are skipped. If no usable name
or MAC address is available, the tracker displays `Unnamed device`. The
`google_wifi_name` attribute follows the same priority, and the `host_name`
attribute reflects this preferred name rather than necessarily the DHCP hostname.
Existing device names may require an integration reload to refresh; names manually
assigned in Home Assistant take precedence.

Connected-client counts (including total, Wi-Fi, wired, guest, per-access-point, and
Family Wi-Fi counts) and the access-point count are numeric measurement sensors. Home
Assistant can graph these sensors and treats them as measurements rather than textual activity.

The local status API supplies uptime rather than an exact boot timestamp. The
integration derives **Last restart** from that uptime and retains the existing value
when a new estimate differs by less than 30 seconds. This prevents request timing and
whole-second rounding from repeatedly changing the entity by a few seconds; a real
restart still updates it.

## Integration domain

This integration intentionally uses the unique domain `google_wifi_foyer` rather than
overriding Home Assistant's existing `google_wifi` integration.
