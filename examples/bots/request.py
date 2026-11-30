"""Call the FRAKTUM v1 Bot API using Python's standard library."""

import json
import os
import urllib.parse
import urllib.request


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def request(operation, payload):
    base = os.environ["FRAKTUM_BOT_URL"]
    endpoint = urllib.parse.urlsplit(base)
    if endpoint.scheme != "https" and not (
        endpoint.scheme == "http" and endpoint.hostname in ("localhost", "127.0.0.1", "::1")
    ):
        raise ValueError("HTTPS is required outside loopback")
    bot_token = os.environ["FRAKTUM_BOT_TOKEN"]
    message = urllib.request.Request(
        base.rstrip("/") + "/v1/bots/" + operation,
        data=json.dumps(payload).encode(),
        headers={"Authorization": "Bot " + bot_token, "Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.build_opener(NoRedirect()).open(message, timeout=12) as response:
        return json.load(response)


if __name__ == "__main__":
    print(request("channels", {"club": os.environ["FRAKTUM_CLUB_ID"]}))
