import pytest
from starlette.requests import Request

from app.net.client_ip import UNKNOWN_CLIENT, client_ip, normalize_ip


def make_request(
    xff: str | list[str] | None = None, host: str | None = "10.0.0.9"
) -> Request:
    lines = [xff] if isinstance(xff, str) else (xff or [])
    scope = {
        "type": "http",
        "headers": [(b"x-forwarded-for", line.encode()) for line in lines],
        "client": (host, 4000) if host is not None else None,
    }
    return Request(scope)


def test_zero_hops_uses_the_socket_address_and_ignores_the_header():
    request = make_request("1.1.1.1, 2.2.2.2")
    assert client_ip(request, 0) == "10.0.0.9"


def test_one_hop_takes_the_last_entry():
    assert client_ip(make_request("1.1.1.1, 2.2.2.2, 3.3.3.3"), 1) == "3.3.3.3"


def test_two_hops_take_the_second_to_last_entry():
    assert client_ip(make_request("1.1.1.1, 2.2.2.2, 3.3.3.3"), 2) == "2.2.2.2"


def test_a_spoofed_leftmost_entry_does_not_change_the_key():
    honest = client_ip(make_request("198.51.100.4"), 1)
    spoofed = client_ip(make_request("6.6.6.6, 7.7.7.7, 198.51.100.4"), 1)
    assert honest == spoofed == "198.51.100.4"


def test_whitespace_is_trimmed():
    assert client_ip(make_request("  1.1.1.1 ,\t2.2.2.2  "), 1) == "2.2.2.2"


def test_several_header_lines_are_one_list():
    assert client_ip(make_request(["1.1.1.1", "2.2.2.2"]), 1) == "2.2.2.2"
    assert client_ip(make_request(["1.1.1.1, 2.2.2.2", "3.3.3.3"]), 2) == "2.2.2.2"


@pytest.mark.parametrize(
    "header",
    [None, "", "   ", ",", "1.1.1.1,", "not-an-ip", "1.1.1.1, garbage", "999.1.1.1", "1.1.1.1:80"],
)
def test_missing_or_malformed_headers_fall_back_to_the_socket(header):
    assert client_ip(make_request(header), 1) == "10.0.0.9"


def test_fewer_entries_than_hops_falls_back():
    assert client_ip(make_request("1.1.1.1"), 2) == "10.0.0.9"
    assert client_ip(make_request("1.1.1.1, 2.2.2.2"), 3) == "10.0.0.9"


def test_no_peer_address_gives_unknown():
    assert client_ip(make_request(None, host=None), 0) == UNKNOWN_CLIENT
    assert client_ip(make_request("garbage", host=None), 1) == UNKNOWN_CLIENT


def test_a_non_ip_peer_is_used_as_it_is():
    assert client_ip(make_request(None, host="testclient"), 0) == "testclient"


def test_ipv6_is_bucketed_by_the_64():
    a = client_ip(make_request("2001:db8:1:2:aaaa:bbbb:cccc:dddd"), 1)
    b = client_ip(make_request("2001:DB8:1:2:0:0:0:1"), 1)
    c = client_ip(make_request("2001:db8:1:3::1"), 1)
    assert a == b == "2001:db8:1:2::/64"
    assert c == "2001:db8:1:3::/64"


def test_ipv6_socket_address_is_bucketed_too():
    assert client_ip(make_request(None, host="2001:db8::5"), 0) == "2001:db8::/64"


def test_ipv4_mapped_ipv6_counts_as_ipv4():
    assert normalize_ip("::ffff:203.0.113.9") == "203.0.113.9"
    assert client_ip(make_request("::ffff:203.0.113.9"), 1) == "203.0.113.9"


def test_normalize_ip_rejects_non_addresses():
    assert normalize_ip("example.com") is None
    assert normalize_ip("") is None
