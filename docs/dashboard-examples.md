# Device overviews

For search and optional pause controls, try the [bundled Google Wifi Foyer card](dashboard-card.md).
The examples below are alternatives you can configure separately.

| Choose a card | What it shows | Required custom cards |
| --- | --- | --- |
| [Compact list](examples/device-overview.yaml) | All device trackers, sorted by name, with MAC addresses when available | [Auto Entities](https://github.com/thomasloven/lovelace-auto-entities) and [Multiple Entity Row](https://github.com/benct/lovelace-multiple-entity-row) |
| [Markdown table](examples/markdown-card.yaml) | Google Wifi clients with connected devices first | None |
| [Searchable table](examples/flex-table-card.yaml) | Google Wifi clients with text search and sortable columns | [Auto Entities](https://github.com/thomasloven/lovelace-auto-entities) and [Flex Table Card](https://github.com/custom-cards/flex-table-card) |

## Add a card

1. Open **Settings → Marketplace**, install the custom cards listed for your example and reload the browser. Skip this step for the Markdown table.
2. Open the YAML file linked above and copy its contents.
3. Edit your Home Assistant dashboard, choose **Add card → Manual**, paste the YAML and save.

The compact list fits narrow screens. The tables work best in a wide dashboard
section. Both tables select trackers with a `google_wifi_name` attribute across
all configured networks. Disabled trackers do not appear.

## Compact list

<img src="images/compact-list.png" width="380" alt="Ten fictional devices with MAC addresses and Home or Away status">

This illustration uses ten fictional devices. The [compact list YAML](examples/device-overview.yaml)
shows all matching trackers.

The compact list matches `device_tracker.*` across all integrations, including
the Home Assistant Companion App. A device tracked by multiple integrations
can appear more than once.

To show only Google Wifi clients, add these lines directly below `entity_id` at the same
indentation as `options` inside the include rule.

```yaml
attributes:
  google_wifi_name: /.+/
```

## Markdown table

![Full-width Markdown table showing six connected and four offline clients](images/markdown-card.png)

The [Markdown card](examples/markdown-card.yaml) uses the same ten fictional
devices as the compact list. It shows connected clients first. Use a wide
dashboard section to fit all eight columns.

## Searchable table

![Flex Table Card with a search box and all eight columns visible for ten fictional clients](images/flex-table-card.png)

The [searchable table](examples/flex-table-card.yaml) uses Auto Entities and
Flex Table Card. Try typing `Maple` into the search box to see the three
clients associated with that access point in this example.

## Read the tables

**Paused** includes both individual and Family Wi-Fi pauses. A client can be
connected while its internet access is paused. See [individual internet controls](../README.md#individual-internet-controls)
to enable the switches. A dash means the value is unavailable. The searchable
table formats **Last seen** in your browser's local time.

The two tables are adapted from [myTselectionPublic's examples in issue #3](https://github.com/bkflatekvaal/ha-google-wifi-foyer/issues/3).
