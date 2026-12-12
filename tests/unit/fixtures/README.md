# Test fixtures

The files in this folder are input for the unit tests in `tests/unit/`.

## TLS test files (not a secret)

- `test-tls-cert.pem`: a self-signed certificate for `127.0.0.1`.
- `test-tls-server.pem`: the private key of that certificate, and the certificate.

These two files are a throwaway test certificate and key. They are not a secret.
`tests/unit/test-net.js` starts a local TLS fixture server on `127.0.0.1` with
`test-tls-server.pem`, and the client trusts only `test-tls-cert.pem`. No other
system uses this certificate or this key. Do not use them for anything else.

## Other files

- `awww-query.json`, `awww-query.txt`: output of `awww query --json` and `awww query`.
- `hyprpaper-listactive.txt`: output of `hyprctl hyprpaper listactive`.
- `outputs/`: monitor lists of Hyprland, niri and Sway, with two monitors each.
