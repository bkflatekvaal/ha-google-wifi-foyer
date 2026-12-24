# Google Wifi Foyer

Track devices on Google Wifi and Nest Wifi networks in Home Assistant. See
which access point each client uses, pause internet access for individual
devices or Family Wi-Fi groups, and manage the guest network.

The integration checks for changes every 30 seconds. It uses an unofficial
Google API, so changes at Google can interrupt service.

## Official dashboard card

The **Google Wifi Foyer** card comes with the integration. No separate card
installation or manual resource setup is required.

![Google Wifi Foyer dashboard showing client counts, Family Wi-Fi and pause controls](docs/images/dashboard-card.png)

*Example with fictional clients and optional controls enabled.*

After [connecting your network](#connect-your-network), reload the browser,
edit a dashboard and choose **Add card → Google Wifi Foyer**. The card and
visual editor are in English. To add it manually, paste this YAML.

```yaml
type: custom:google-wifi-foyer-card
```

- **Find a device** by name, IP, MAC, room or group. Select a counter to filter by status.
- **Choose a network** in the editor or view all configured networks together.
- **Control internet access** from the card. It starts in read-only mode.
  [Enable client switches](#individual-internet-controls) and turn on **Enable controls**
  in the editor. Group controls are a separate option.

[Set up protected clients, confirmations and display options](docs/dashboard-card.md).

## Installation

1. Open **Settings → Marketplace** in Home Assistant and search for **Google Wifi Foyer**.
2. If it is missing, select **Add from link**, paste
   `https://github.com/bkflatekvaal/ha-google-wifi-foyer` and select **Add**.
   Connect GitHub if prompted.
3. Open **Google Wifi Foyer**, select **Install** and restart Home Assistant if prompted.

<details>
<summary>Manual installation</summary>

Download the [latest release](https://github.com/bkflatekvaal/ha-google-wifi-foyer/releases/latest).
Copy `custom_components/google_wifi_foyer` to `/config/custom_components/google_wifi_foyer`
and restart Home Assistant.

</details>

## Connect your network

1. If setup did not open automatically, go to **Settings → Devices & services → Add integration** and select **Google Wifi Foyer**.
2. Open [Google EmbeddedSetup](https://accounts.google.com/EmbeddedSetup) in a desktop browser. Sign in with the Google account that owns or manages the network.
3. In the browser's developer tools, open the cookies for `accounts.google.com`. Copy the entire `oauth_token` value, including the `oauth2_4/` prefix.
4. Enter the account email and token in Home Assistant, then choose your network. Repeat setup for each additional network.

**Keep the token private.** Home Assistant stores the reusable master token
in the integration's config entry and discards the setup cookie value.
Protect your backups and `.storage` folder.

## Alternative dashboard examples

| Example YAML | Devices shown | Required custom cards |
| --- | --- | --- |
| [Markdown table](docs/examples/markdown-card.yaml) | Google Wifi clients | None |
| [Compact list](docs/examples/device-overview.yaml) | All `device_tracker` entities across all integrations | [Auto Entities](https://github.com/thomasloven/lovelace-auto-entities) and [Multiple Entity Row](https://github.com/benct/lovelace-multiple-entity-row) |
| [Searchable table](docs/examples/flex-table-card.yaml) | Google Wifi clients | [Auto Entities](https://github.com/thomasloven/lovelace-auto-entities) and [Flex Table Card](https://github.com/custom-cards/flex-table-card) |

Install the required cards from **Settings → Marketplace**.
[See how to add and customize the cards](docs/dashboard-examples.md).

## Individual internet controls

Each client's **Internet paused** switch is **disabled by default**.

1. Go to **Settings → Devices & services → Entities**.
2. Filter by **Google Wifi Foyer** and show disabled entities.
3. Open the client's **Internet paused** settings, select **Enabled** and save.

Turn the switch **on** to pause internet access or **off** to lift the
individual pause. A client can stay connected to Wi-Fi while paused.
Family Wi-Fi rules still apply. The tracker's `internet_paused` attribute
shows the combined status.

## Network monitoring

View client counts, connection details, access point diagnostics and Family
Wi-Fi schedules. You can also adjust access point lights and switch guest
Wi-Fi on or off. If Google cannot retrieve the disabled guest network's
credentials, enter them under **Configure**.

[Learn how trackers, names and sensors work](docs/entity-behavior.md).
