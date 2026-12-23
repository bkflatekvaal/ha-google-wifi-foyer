"""API client for the undocumented Google Wifi Foyer API."""

from __future__ import annotations

import asyncio
import hashlib
import ipaddress
import logging
import time
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote

import aiohttp
import gpsoauth
import grpc
from homeassistant.core import HomeAssistant
from requests import RequestException

from .const import (
    ACCESSPOINTS_SCOPE,
    FOYER_BASE_URL,
    FOYER_GRPC_TARGET,
    GOOGLE_HOME_APP,
    GOOGLE_HOME_CLIENT_SIG,
    TOKEN_REFRESH_MARGIN_SECONDS,
)

_LOGGER = logging.getLogger(__name__)

GPSOAUTH_TIMEOUT_SECONDS = 30
FOYER_GRPC_TIMEOUT_SECONDS = 30
LOCAL_STATUS_TIMEOUT_SECONDS = 5

_CREATE_SENSITIVE_OPERATION = (
    "/google.wirelessaccess.accesspoints.v2.StationsService/"
    "CreateOperationForListSensitiveInfo"
)
_LIST_SENSITIVE_INFO = (
    "/google.wirelessaccess.accesspoints.v2.StationsService/ListSensitiveInfo"
)
_UPDATE_GUEST_WIRELESS_CONFIG = (
    "/google.wirelessaccess.accesspoints.v2.NetworkSettingsService/"
    "UpdateGuestWirelessConfig"
)
_CREATE_OPERATION_FOR_GET_PSKS = (
    "/google.wirelessaccess.accesspoints.v2.NetworkSettingsService/"
    "CreateOperationForGetPsks"
)
_GET_PSKS = (
    "/google.wirelessaccess.accesspoints.v2.NetworkSettingsService/GetPsks"
)


class GoogleWifiFoyerError(Exception):
    """Base exception."""


class GoogleWifiFoyerAuthError(GoogleWifiFoyerError):
    """A service rejected an otherwise renewable access token."""


class GoogleWifiFoyerCredentialError(GoogleWifiFoyerAuthError):
    """The persisted Google master credential is no longer usable."""


class GoogleWifiFoyerConnectionError(GoogleWifiFoyerError):
    """Connection to Foyer failed."""


@dataclass(slots=True)
class FoyerToken:
    """Cached short-lived OAuth token."""

    value: str
    expires_at: float


class GoogleWifiFoyerApi:
    """Small async wrapper around gpsoauth and the Foyer REST API."""

    def __init__(
        self,
        hass: HomeAssistant,
        session: aiohttp.ClientSession,
        email: str,
        master_token: str,
        android_id: str,
    ) -> None:
        self._hass = hass
        self._session = session
        self.email = email
        self.master_token = master_token
        self.android_id = android_id
        self._token: FoyerToken | None = None
        self._token_lock = asyncio.Lock()
        self._android_id_fingerprint = hashlib.sha256(
            android_id.encode("ascii", errors="replace")
        ).hexdigest()[:8]
        _LOGGER.debug(
            "Initialized Foyer authentication (android_id_fingerprint=%s)",
            self._android_id_fingerprint,
        )

    @classmethod
    async def async_exchange_oauth_token(
        cls,
        hass: HomeAssistant,
        email: str,
        oauth_token: str,
        android_id: str,
    ) -> str:
        """Exchange EmbeddedSetup oauth_token for a reusable master token."""

        def _exchange() -> dict[str, str]:
            return gpsoauth.exchange_token(email, oauth_token, android_id)

        try:
            async with asyncio.timeout(GPSOAUTH_TIMEOUT_SECONDS):
                response = await hass.async_add_executor_job(_exchange)
        except (RequestException, asyncio.TimeoutError) as err:
            raise GoogleWifiFoyerConnectionError(
                f"Could not connect to Google authentication: {err}"
            ) from err
        except Exception as err:
            raise GoogleWifiFoyerAuthError(f"Token exchange failed: {err}") from err

        master_token = response.get("Token")
        if not master_token:
            error = response.get("Error") or response.get("error") or "unknown error"
            raise GoogleWifiFoyerAuthError(
                f"Google did not return a master token: {error}"
            )

        return master_token

    async def async_validate_auth(self) -> None:
        """Validate the stored master token."""
        await self._async_get_access_token(force_refresh=True)

    async def _async_get_access_token(self, force_refresh: bool = False) -> str:
        now = time.time()

        if (
            not force_refresh
            and self._token is not None
            and self._token.expires_at - TOKEN_REFRESH_MARGIN_SECONDS > now
        ):
            _LOGGER.debug("Using cached Foyer access token")
            return self._token.value

        async with self._token_lock:
            now = time.time()
            if (
                not force_refresh
                and self._token is not None
                and self._token.expires_at - TOKEN_REFRESH_MARGIN_SECONDS > now
            ):
                _LOGGER.debug("Using cached Foyer access token after lock wait")
                return self._token.value

            def _oauth() -> dict[str, str]:
                return gpsoauth.perform_oauth(
                    self.email,
                    self.master_token,
                    self.android_id,
                    service=ACCESSPOINTS_SCOPE,
                    app=GOOGLE_HOME_APP,
                    client_sig=GOOGLE_HOME_CLIENT_SIG,
                )

            _LOGGER.debug(
                "Requesting fresh Foyer access token (forced=%s, "
                "android_id_fingerprint=%s)",
                force_refresh,
                self._android_id_fingerprint,
            )
            response: dict[str, str] = {}
            for auth_attempt in range(2):
                try:
                    async with asyncio.timeout(GPSOAUTH_TIMEOUT_SECONDS):
                        response = await self._hass.async_add_executor_job(_oauth)
                except (RequestException, asyncio.TimeoutError) as err:
                    _LOGGER.debug(
                        "Google token mint transport failure (error_type=%s)",
                        type(err).__name__,
                    )
                    raise GoogleWifiFoyerConnectionError(
                        "Could not connect to Google authentication"
                    ) from err
                except Exception as err:
                    _LOGGER.debug(
                        "Unexpected Google token mint failure (error_type=%s)",
                        type(err).__name__,
                    )
                    raise GoogleWifiFoyerConnectionError(
                        "Google authentication token mint failed unexpectedly"
                    ) from err

                if not isinstance(response, dict):
                    _LOGGER.warning(
                        "Google returned a malformed token response "
                        "(stage=perform_oauth, response_type=%s)",
                        type(response).__name__,
                    )
                    raise GoogleWifiFoyerConnectionError(
                        "Google returned a malformed authentication response"
                    )

                if response.get("Auth"):
                    break

                error = response.get("Error") or response.get("error")
                if (
                    isinstance(error, str)
                    and error.casefold() == "badauthentication"
                ):
                    _LOGGER.warning(
                        "Google rejected the persisted master credential "
                        "(stage=perform_oauth, attempt=%s, error=BadAuthentication, "
                        "android_id_fingerprint=%s)",
                        auth_attempt + 1,
                        self._android_id_fingerprint,
                    )
                    if auth_attempt == 0:
                        continue
                    raise GoogleWifiFoyerCredentialError(
                        "Google rejected the persisted master credential"
                    )
                break

            token = response.get("Auth")
            if not token:
                error = response.get("Error") or response.get("error")
                _LOGGER.warning(
                    "Google did not mint a Foyer access token "
                    "(stage=perform_oauth, error=%s)",
                    error
                    if error in {"ServiceDisabled", "RateLimitExceeded"}
                    else "unclassified",
                )
                raise GoogleWifiFoyerAuthError(
                    "Google did not return a usable access token"
                )

            try:
                lifetime = int(response.get("ExpiresInDurationSec", "3600"))
            except (TypeError, ValueError):
                lifetime = 3600

            self._token = FoyerToken(
                value=token,
                expires_at=time.time() + max(lifetime, 0),
            )
            _LOGGER.debug(
                "Fresh Foyer access token minted (lifetime_seconds=%s)", lifetime
            )
            return token

    async def _async_get_json(self, path: str) -> dict[str, Any]:
        """Perform authenticated GET and return JSON."""
        token = await self._async_get_access_token()
        url = f"{FOYER_BASE_URL}{path}"

        for attempt in range(2):
            try:
                async with self._session.get(
                    url,
                    headers={
                        "Authorization": f"Bearer {token}",
                        "Accept": "application/json",
                    },
                    timeout=aiohttp.ClientTimeout(total=30),
                ) as response:
                    if response.status == 401 and attempt == 0:
                        _LOGGER.debug(
                            "Foyer REST rejected cached access token; minting a fresh "
                            "token and retrying once (status=401)"
                        )
                        token = await self._async_get_access_token(force_refresh=True)
                        continue

                    if response.status in (401, 403):
                        _LOGGER.warning(
                            "Foyer REST authorization failed after token refresh "
                            "(status=%s, attempt=%s)",
                            response.status,
                            attempt + 1,
                        )
                        raise GoogleWifiFoyerAuthError(
                            f"Foyer authorization failed (HTTP {response.status})"
                        )

                    if response.status >= 400:
                        _LOGGER.debug(
                            "Foyer REST request failed (status=%s)", response.status
                        )
                        raise GoogleWifiFoyerConnectionError(
                            f"Foyer returned HTTP {response.status}"
                        )

                    data = await response.json(content_type=None)
                    if not isinstance(data, dict):
                        raise GoogleWifiFoyerConnectionError(
                            "Foyer returned an unexpected response"
                        )
                    return data

            except GoogleWifiFoyerError:
                raise
            except (aiohttp.ClientError, asyncio.TimeoutError, ValueError) as err:
                raise GoogleWifiFoyerConnectionError(
                    f"Could not connect to Foyer: {err}"
                ) from err

        raise GoogleWifiFoyerAuthError("Unable to authenticate with Foyer")

    async def _async_put_json(
        self, path: str, payload: dict[str, Any]
    ) -> dict[str, Any]:
        """Perform an authenticated JSON PUT."""
        token = await self._async_get_access_token()
        url = f"{FOYER_BASE_URL}{path}"

        for attempt in range(2):
            try:
                async with self._session.put(
                    url,
                    json=payload,
                    headers={
                        "Authorization": f"Bearer {token}",
                        "Accept": "application/json",
                        "Content-Type": "application/json; charset=utf-8",
                    },
                    timeout=aiohttp.ClientTimeout(total=30),
                ) as response:
                    if response.status == 401 and attempt == 0:
                        _LOGGER.debug(
                            "Foyer REST rejected cached access token; minting a fresh "
                            "token and retrying once (status=401)"
                        )
                        token = await self._async_get_access_token(force_refresh=True)
                        continue
                    if response.status in (401, 403):
                        _LOGGER.warning(
                            "Foyer REST authorization failed after token refresh "
                            "(status=%s, attempt=%s)",
                            response.status,
                            attempt + 1,
                        )
                        raise GoogleWifiFoyerAuthError(
                            f"Foyer authorization failed (HTTP {response.status})"
                        )
                    if response.status >= 400:
                        _LOGGER.debug(
                            "Foyer REST request failed (status=%s)", response.status
                        )
                        raise GoogleWifiFoyerConnectionError(
                            f"Foyer returned HTTP {response.status}"
                        )
                    data = await response.json(content_type=None)
                    if not isinstance(data, dict):
                        raise GoogleWifiFoyerConnectionError(
                            "Foyer returned an unexpected response"
                        )
                    return data
            except GoogleWifiFoyerError:
                raise
            except (aiohttp.ClientError, asyncio.TimeoutError, ValueError) as err:
                raise GoogleWifiFoyerConnectionError(
                    f"Could not connect to Foyer: {err}"
                ) from err

        raise GoogleWifiFoyerAuthError("Unable to authenticate with Foyer")

    async def async_set_station_paused(
        self, group_id: str, station_id: str, paused: bool
    ) -> None:
        """Pause or resume one client using Foyer's single-station payload."""
        response = await self._async_put_json(
            f"/v2/groups/{group_id}/stationBlocking?prettyPrint=false",
            {"blocked": "true" if paused else "false", "stationId": station_id},
        )
        operation = response.get("operation")
        if (
            not isinstance(operation, dict)
            or operation.get("operationState") != "CREATED"
        ):
            raise GoogleWifiFoyerConnectionError(
                "Foyer did not confirm the station request"
            )

    async def async_set_family_paused(
        self, group_id: str, family_id: str, paused: bool
    ) -> None:
        """Pause or resume every station in a Family Wi-Fi group."""
        await self._async_put_json(
            f"/v2/groups/{group_id}/stationBlocking?prettyPrint=false",
            {"blocked": paused, "stationSetId": [family_id]},
        )

    async def async_set_guest_network_enabled(
        self,
        group_id: str,
        enabled: bool,
        ssid: str,
        fallback_guest_psk: str | None = None,
    ) -> None:
        """Enable or disable the guest wireless network."""
        try:
            guest_psk = await self.async_get_guest_psk(group_id)
        except GoogleWifiFoyerConnectionError:
            if not fallback_guest_psk:
                raise
            guest_psk = fallback_guest_psk

        # UpdateGuestWirelessConfig replaces the complete configuration. The
        # current SSID and PSK must be sent even when only enabled is changing.
        enabled_wrapper = _encode_varint_field(1, int(enabled))
        wireless_config = _encode_string_field(1, ssid) + _encode_string_field(
            2, guest_psk
        )
        await self._async_grpc_unary(
            _UPDATE_GUEST_WIRELESS_CONFIG,
            _encode_string_field(1, group_id)
            + _encode_message_field(2, enabled_wrapper)
            + _encode_message_field(3, wireless_config),
        )

    async def async_get_guest_psk(self, group_id: str) -> str:
        """Retrieve the guest PSK needed to preserve wireless configuration."""
        create_response = await self._async_grpc_unary(
            _CREATE_OPERATION_FOR_GET_PSKS, _encode_string_field(1, group_id)
        )
        operation = _first_length_delimited(create_response, 1)
        operation_id = _first_string(operation, 1) if operation is not None else None
        if not operation_id:
            raise GoogleWifiFoyerConnectionError(
                "Foyer did not return a PSK operation ID"
            )

        await self._async_wait_for_operation(operation_id)

        response = await self._async_grpc_unary(
            _GET_PSKS, _encode_string_field(1, operation_id)
        )
        guest_psk = _first_string(response, 2)
        if not guest_psk:
            raise GoogleWifiFoyerConnectionError(
                "Foyer did not return the current guest-network password"
            )
        return guest_psk

    async def _async_wait_for_operation(self, operation_id: str) -> None:
        """Wait until a Foyer operation is ready for its follow-up RPC."""
        encoded_id = quote(operation_id, safe="")
        for _ in range(20):
            operation = await self._async_get_json(
                f"/v2/operations/{encoded_id}?prettyPrint=false"
            )
            state = operation.get("operationState") or operation.get("state")
            if state in ("DONE", "COMPLETED"):
                return
            if state in ("FAILED", "CANCELLED"):
                raise GoogleWifiFoyerConnectionError(
                    f"Foyer PSK operation ended in state {state}"
                )
            await asyncio.sleep(0.5)
        raise GoogleWifiFoyerConnectionError("Foyer PSK operation timed out")

    async def async_set_ap_indicator(self, access_point_id: str, intensity: int) -> None:
        """Set an access point's status-light intensity."""
        await self._async_put_json(
            f"/v2/accesspoints/{access_point_id}/lighting?prettyPrint=false",
            {"automatic": False, "intensity": intensity},
        )

    async def async_get_groups(self) -> list[dict[str, Any]]:
        """Return Google Wifi networks available to the account."""
        data = await self._async_get_json("/v2/groups?prettyPrint=false")
        groups = data.get("groups", [])
        if not isinstance(groups, list):
            return []
        return [group for group in groups if isinstance(group, dict)]

    async def async_get_group(self, group_id: str) -> dict[str, Any] | None:
        """Return one Google Wifi network from the groups response."""
        return next(
            (
                group
                for group in await self.async_get_groups()
                if group.get("id") == group_id
            ),
            None,
        )

    async def async_get_stations(self, group_id: str) -> list[dict[str, Any]]:
        """Return stations for one Google Wifi network."""
        data = await self._async_get_json(
            f"/v2/groups/{group_id}/stations?prettyPrint=false"
        )
        stations = data.get("stations", [])
        if not isinstance(stations, list):
            return []
        return [station for station in stations if isinstance(station, dict)]

    async def async_get_local_status(self, host: str) -> dict[str, Any]:
        """Return status data from a Google Wifi access point's local API."""
        try:
            address = ipaddress.ip_address(host)
        except ValueError as err:
            raise GoogleWifiFoyerConnectionError(
                f"Invalid access point IP address: {host}"
            ) from err

        if not (address.is_private or address.is_link_local):
            raise GoogleWifiFoyerConnectionError(
                f"Refusing to query non-local access point address: {host}"
            )

        formatted_host = f"[{address}]" if address.version == 6 else str(address)
        try:
            async with self._session.get(
                f"http://{formatted_host}/api/v1/status",
                timeout=aiohttp.ClientTimeout(total=LOCAL_STATUS_TIMEOUT_SECONDS),
            ) as response:
                response.raise_for_status()
                data = await response.json(content_type=None)
        except (aiohttp.ClientError, asyncio.TimeoutError, ValueError) as err:
            raise GoogleWifiFoyerConnectionError(
                f"Could not fetch local status from {host}: {err}"
            ) from err

        if not isinstance(data, dict):
            raise GoogleWifiFoyerConnectionError(
                f"Access point {host} returned an unexpected response"
            )
        return data

    async def async_get_sensitive_info(
        self, group_id: str, station_ids: list[str]
    ) -> dict[str, dict[str, Any]]:
        """Return optional MAC and IPv6 information keyed by station ID."""
        if not station_ids:
            return {}

        create_request = _encode_string_field(1, group_id) + b"".join(
            _encode_string_field(2, station_id) for station_id in station_ids
        )
        create_response = await self._async_grpc_unary(
            _CREATE_SENSITIVE_OPERATION, create_request
        )

        operation = _first_length_delimited(create_response, 1)
        if operation is None:
            raise GoogleWifiFoyerConnectionError(
                "Foyer did not return a sensitive-info operation"
            )
        operation_id = _first_string(operation, 1)
        if not operation_id:
            raise GoogleWifiFoyerConnectionError(
                "Foyer returned a sensitive-info operation without an ID"
            )

        response = await self._async_grpc_unary(
            _LIST_SENSITIVE_INFO,
            _encode_string_field(1, operation_id),
        )

        sensitive_info: dict[str, dict[str, Any]] = {}
        for record in _length_delimited_fields(response, 2):
            station_id = _first_string(record, 1)
            if not station_id:
                continue
            mac_address = _first_string(record, 2)
            ipv6_addresses = [
                value.decode("utf-8")
                for value in _length_delimited_fields(record, 3)
                if value
            ]
            sensitive_info[station_id] = {
                "macAddress": mac_address,
                "ipv6Addresses": ipv6_addresses,
            }

        return sensitive_info

    async def _async_grpc_unary(self, path: str, request: bytes) -> bytes:
        """Perform an authenticated unary Foyer gRPC request."""
        token = await self._async_get_access_token()

        for attempt in range(2):
            channel = grpc.aio.secure_channel(
                FOYER_GRPC_TARGET, grpc.ssl_channel_credentials()
            )
            try:
                call = channel.unary_unary(
                    path,
                    request_serializer=lambda value: value,
                    response_deserializer=lambda value: value,
                )
                return await call(
                    request,
                    metadata=(("authorization", f"Bearer {token}"),),
                    timeout=FOYER_GRPC_TIMEOUT_SECONDS,
                )
            except grpc.aio.AioRpcError as err:
                if (
                    err.code()
                    in (
                        grpc.StatusCode.UNAUTHENTICATED,
                        grpc.StatusCode.PERMISSION_DENIED,
                    )
                    and attempt == 0
                ):
                    _LOGGER.debug(
                        "Foyer gRPC rejected cached access token; minting a fresh "
                        "token and retrying once (status=%s)",
                        err.code().name,
                    )
                    token = await self._async_get_access_token(force_refresh=True)
                    continue
                if err.code() in (
                    grpc.StatusCode.UNAUTHENTICATED,
                    grpc.StatusCode.PERMISSION_DENIED,
                ):
                    _LOGGER.warning(
                        "Foyer gRPC authorization failed after token refresh "
                        "(status=%s, attempt=%s)",
                        err.code().name,
                        attempt + 1,
                    )
                    raise GoogleWifiFoyerAuthError(
                        f"Foyer gRPC authorization failed ({err.code().name})"
                    ) from err
                raise GoogleWifiFoyerConnectionError(
                    f"Foyer gRPC request failed ({err.code().name}): {err.details()}"
                ) from err
            finally:
                await channel.close()

        raise GoogleWifiFoyerAuthError("Unable to authenticate with Foyer gRPC")


def _encode_varint(value: int) -> bytes:
    """Encode a non-negative protobuf varint."""
    encoded = bytearray()
    while value > 0x7F:
        encoded.append((value & 0x7F) | 0x80)
        value >>= 7
    encoded.append(value)
    return bytes(encoded)


def _encode_string_field(field_number: int, value: str) -> bytes:
    """Encode a length-delimited protobuf string field."""
    payload = value.encode("utf-8")
    return (
        _encode_varint((field_number << 3) | 2) + _encode_varint(len(payload)) + payload
    )


def _encode_varint_field(field_number: int, value: int) -> bytes:
    """Encode a protobuf varint field."""
    return _encode_varint(field_number << 3) + _encode_varint(value)


def _encode_message_field(field_number: int, payload: bytes) -> bytes:
    """Encode a length-delimited protobuf message field."""
    return (
        _encode_varint((field_number << 3) | 2)
        + _encode_varint(len(payload))
        + payload
    )


def _decode_varint(data: bytes, offset: int) -> tuple[int, int]:
    """Decode a protobuf varint and return its value and next offset."""
    value = 0
    shift = 0
    while offset < len(data) and shift < 64:
        byte = data[offset]
        offset += 1
        value |= (byte & 0x7F) << shift
        if not byte & 0x80:
            return value, offset
        shift += 7
    raise ValueError("Invalid protobuf varint")


def _length_delimited_fields(data: bytes, wanted_field: int) -> list[bytes]:
    """Extract occurrences of one length-delimited protobuf field."""
    values: list[bytes] = []
    offset = 0
    while offset < len(data):
        tag, offset = _decode_varint(data, offset)
        field_number = tag >> 3
        wire_type = tag & 7
        if wire_type == 0:
            _, offset = _decode_varint(data, offset)
            continue
        if wire_type == 1:
            offset += 8
            continue
        if wire_type == 2:
            length, offset = _decode_varint(data, offset)
            end = offset + length
            if end > len(data):
                raise ValueError("Invalid protobuf field length")
            if field_number == wanted_field:
                values.append(data[offset:end])
            offset = end
            continue
        if wire_type == 5:
            offset += 4
            continue
        raise ValueError(f"Unsupported protobuf wire type: {wire_type}")
    return values


def _first_length_delimited(data: bytes, field_number: int) -> bytes | None:
    """Return the first occurrence of a length-delimited field."""
    values = _length_delimited_fields(data, field_number)
    return values[0] if values else None


def _first_string(data: bytes, field_number: int) -> str | None:
    """Return the first non-empty UTF-8 string field."""
    value = _first_length_delimited(data, field_number)
    if not value:
        return None
    return value.decode("utf-8")
