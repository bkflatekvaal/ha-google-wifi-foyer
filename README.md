# Google Wifi Foyer

Experimental Home Assistant custom integration for Google Wifi / Nest Wifi client presence.

It uses Google's undocumented `googlehomefoyer-pa.googleapis.com` API and the
`https://www.googleapis.com/auth/accesspoints` OAuth scope. This may stop working
without notice if Google changes the private API or authentication flow.

## Current v0.6.0 scope

- UI config flow
- EmbeddedSetup `oauth_token` -> reusable `aas_et` master token
- Select one Wifi network per config entry
- Multiple config entries are supported for multiple Wifi networks
- Poll `/v2/groups/<group_id>/stations` every 30 seconds
- Create a modern Home Assistant `ScannerEntity` device tracker for each station
- Online/offline presence
- IP address and DHCP hostname when provided by Google
- Connection type (wired/wireless)
- MAC address through Foyer's optional sensitive-info RPC
- IPv6 address metadata when returned by sensitive info
- Wireless band
- Friendly type/manufacturer metadata
- Offline `last_seen`
- Automatic reauthentication flow if the stored master token stops working
- Create one child device for each access point, named with its room
- Show an IP address diagnostic sensor on each access point device
- Show local firmware, update, uptime, restart, and status diagnostics from each
  access point's `/api/v1/status` endpoint, plus WAN IP on the primary router.
  Small fluctuations in the restart time inferred from uptime are filtered out
- Show a numeric connected-client measurement and structured client list on each
  access point
- Show numeric total connected-client and access-point measurements, with detailed
  client/access-point lists available as sensor attributes
- Show Family Wi-Fi connected-client, pause, filtering, and schedule information
- Pause and resume Family Wi-Fi groups from Home Assistant switches
- Show the currently prioritized device and prioritization expiry
- Show main and guest SSIDs, guest-network state, and connected guest clients
- Enable and disable the guest network from a Home Assistant switch
- Optionally store the guest SSID and password in the integration's Configure
  dialog as a fallback when Foyer cannot return disabled guest credentials
- Set each access point's indicator brightness to Off, Low, or High
- Show DHCP-reserved static IP addresses on device trackers

## Individual internet controls

Each station has an **Internet paused** switch, disabled by default. In
**Settings → Devices & services → Entities**, filter for disabled Google Wifi
Foyer entities and enable the switches you need. A valid MAC links the switch
to the same device as its tracker. Without one, the switch is standalone.

Turn the switch on to pause internet access or off to remove the individual
pause. The client can stay connected to Wi-Fi. The switch shows only the
individual policy. A Family Wi-Fi group can still block access when the switch
is off. Check the tracker's `internet_paused` attribute for the combined state.
Changes appear when Google reports them, which can take another poll.

## Installation

### HACS (recommended)

1. Open HACS in Home Assistant and select **Integrations**.
2. Open the menu in the upper-right corner and select **Custom repositories**.
3. Enter `https://github.com/bkflatekvaal/ha-google-wifi-foyer`, select
   **Integration** as the category, and add the repository.
4. Find **Google Wifi Foyer** in HACS and select **Download**.
5. Restart Home Assistant.
6. Go to **Settings -> Devices & services -> Add integration** and select
   **Google Wifi Foyer**.

### Manual installation

Copy `custom_components/google_wifi_foyer` from the
[repository](https://github.com/bkflatekvaal/ha-google-wifi-foyer) to
`/config/custom_components/google_wifi_foyer`, then restart Home Assistant and
add **Google Wifi Foyer** from **Settings -> Devices & services**.

Home Assistant installs the required Python dependencies automatically.

The gRPC requirement allows Home Assistant to select its own constrained version
(including `grpcio==1.83.1` in Home Assistant 2026.10). An exact older pin can
prevent integration setup after a Home Assistant upgrade. If your log reports
`Requirements for google_wifi_foyer not found: ['grpcio==1.78.0']`, replace the
installed integration with this updated copy and restart Home Assistant.

## Getting the oauth_token

1. Open `https://accounts.google.com/EmbeddedSetup` in a browser.
2. Sign in using the Google account that owns/manages the Wifi network.
3. Open browser developer tools.
4. Find the `oauth_token` cookie for `accounts.google.com`.
5. Copy the **entire** value, including the `oauth2_4/` prefix.
6. Paste it into the integration config flow.

The short-lived `oauth_token` is exchanged during setup and is **not stored**.
The resulting reusable `aas_et/...` master token **is stored in the Home Assistant
config entry**, because it is required to refresh access tokens during normal operation.
Protect Home Assistant backups and `.storage` as you would other stored credentials.

## Entity behavior

Google's station API reports current clients with `connected: true`. Offline clients
are normally returned with `status.type = STATION_OFFLINE` and a `lastSeen` timestamp.

All stations returned by Google are created as device trackers, including old/offline
stations. The integration does not explicitly create device-registry entries for
trackers, but Home Assistant may link them to devices known by MAC address.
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

## Notes

This integration intentionally uses the unique domain `google_wifi_foyer` rather than
overriding Home Assistant's existing `google_wifi` integration.
