"""The client address of a request, for rate limiting.

Behind a reverse proxy the socket address is the proxy's, so the real client
comes from `X-Forwarded-For` (XFF). Each proxy appends the address it received
the connection from, so the header reads `client-supplied..., real client,
proxy 1, proxy 2...` and only the entries the app's own proxies added can be
trusted. The leftmost entries are written by the client and can be anything.

With `trusted_hops = N` the app trusts the last N proxies, and the client is
the entry at index `len(entries) - N`: the address the outermost trusted proxy
saw. `N = 0` ignores the header.

On Render, set `TRUSTED_PROXY_HOPS=1`: Render's proxy appends the address it
sees and nothing else sits between it and the service. Verify against Render's
docs how it builds `X-Forwarded-For` (appends to a client-supplied header or
replaces it) before relying on this.

When the header cannot be used (too few entries, or the chosen entry is not an
IP address) the socket address is the fallback. That is the proxy's address
when one is in front, so those requests share one bucket: the safe direction.

IPv6: a single user usually owns a whole /64 and can rotate addresses inside
it, so IPv6 addresses are bucketed by their /64 network (`2001:db8:1:2::/64`).
IPv4-mapped IPv6 addresses (`::ffff:1.2.3.4`) count as the IPv4 address.
"""

import ipaddress

from fastapi import Request

# Returned when the request has no peer address at all.
UNKNOWN_CLIENT = "unknown"
_IPV6_BUCKET_BITS = 64


def normalize_ip(value: str) -> str | None:
    """The bucket key of an IP address string, or None when it is not one."""
    try:
        address = ipaddress.ip_address(value.strip())
    except ValueError:
        return None
    if isinstance(address, ipaddress.IPv6Address):
        if address.ipv4_mapped is not None:
            return str(address.ipv4_mapped)
        return str(ipaddress.ip_network((address, _IPV6_BUCKET_BITS), strict=False))
    return str(address)


def _socket_host(request: Request) -> str:
    host = request.client.host if request.client is not None else None
    if not host:
        return UNKNOWN_CLIENT
    # A non-IP peer (a unix socket path, a test client) is used as it is.
    return normalize_ip(host) or host


def client_ip(request: Request, trusted_hops: int) -> str:
    """The bucket key of the client: a normalized IP, or an IPv6 /64 network."""
    if trusted_hops <= 0:
        return _socket_host(request)
    # A proxy may send several XFF header lines. They are one list, in order.
    entries = [
        part.strip()
        for line in request.headers.getlist("x-forwarded-for")
        for part in line.split(",")
    ]
    if len(entries) < trusted_hops:
        return _socket_host(request)
    return normalize_ip(entries[len(entries) - trusted_hops]) or _socket_host(request)
