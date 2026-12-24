# Google Wifi Foyer dashboard card

The card lists clients, access points and Family Wi-Fi groups. Search by name,
IP, MAC, room or group. Select a counter to filter the list. Open **Detaljer**
for client details. The interface is in Norwegian.

![Google Wifi Foyer card showing four of ten fictional clients and one Family Wi-Fi group](images/dashboard-card.png)

This example uses fictional devices and shows optional controls enabled.

## Add the card

1. Set up [Google Wifi Foyer](../README.md#connect-your-network) and reload your browser.
2. Edit a dashboard and choose **Add card → Google Wifi Foyer**.
3. Select a network under **Nettverk**, or leave **Alle nettverk** selected.
   Choose a title, sort order and page size, then save.

The integration registers the card automatically. No extra Marketplace download
or manual resource entry is needed. If you previously installed a standalone
copy of this card, remove its duplicate dashboard resource and reload the page.

For a read-only card, you can also choose **Manual** and paste this YAML.

```yaml
type: custom:google-wifi-foyer-card
```

## Enable controls

1. For individual clients, [enable their Internet paused switches](../README.md#individual-internet-controls).
   Reload the page after enabling them.
2. In the card editor, select **Tillat styring**. Enable **Styr Family Wi-Fi-grupper**
   separately if you want to control whole groups.
3. Under **Beskyttede klienter**, select devices you rely on to reach Home Assistant.
   This blocks actions on those clients and their groups in this card only.
   Home Assistant permissions and other dashboards are unchanged.

To pause a connected client, choose **Styr** and enter the final four MAC
characters without colons. To pause a group, enter its name. Group pauses also
affect offline members when they reconnect. Pauses have no automatic end time
in this card. Removing one pause leaves other policies in effect.

**Samlet pause** shows the combined status. A client may still be connected to
Wi-Fi while internet access is paused. If the card cannot match a tracker to
one available switch on the same device and network, it only shows details.
Check the MAC address and switch availability. If a confirmation times out,
check Google Home before trying again.

## YAML options

| Option | Default | Purpose |
| --- | --- | --- |
| `title` | `Google Wifi` | Card heading |
| `config_entry_id` | `""` | All networks, or choose one in the editor |
| `page_size` | `25` | Clients per page, from 1 to 200 |
| `sort_by` | `connection` | `connection`, `name`, `ap`, `ip`, `last`, `paused`, `individual` or `family` |
| `controls` | `false` | Allow individual controls and enable the group setting |
| `family_controls` | `false` | Allow group controls when `controls` is also true |
| `protected_trackers` | `[]` | List of tracker IDs to protect, such as `[device_tracker.atlas]` |
