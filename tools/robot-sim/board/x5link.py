"""How the pretend Bluetooth and Wi-Fi tools reach the pretend camera in x5.py."""
import json
import urllib.error
import urllib.request


def call(path='/', body=None):
    request = urllib.request.Request('http://127.0.0.1:9100' + path, json.dumps(body or {}).encode())
    try:
        with urllib.request.urlopen(request, timeout=5) as answer:
            return json.load(answer)
    except urllib.error.HTTPError as e:
        raise LookupError(json.load(e)['error'])
