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
- `outputs/sway-captured.json`: `swaymsg -r -t get_outputs` from headless Sway 1.12 in
  the container of `tests/wayland` (HEADLESS-1 2560x1440 scale 1.25 transform 90,
  HEADLESS-2 1920x1200 scale 1.5, HEADLESS-3 disabled). `outputs/sway-two.json` is the
  same capture with the output names DP-1, eDP-1 and HDMI-A-1.
- `outputs/hyprland-captured.json`: `hyprctl -j monitors all` from Hyprland 0.57.2 in a QEMU VM
  with virtio-gpu and virgl, as in `tests/wayland` (Virtual-1 1920x1200 scale 1.25 transform 1, HEADLESS-2
  3840x2160 scale 2, HEADLESS-3 disabled).
- `outputs/niri-captured.json`: `niri msg --json outputs` from niri 26.04, nested in the
  headless Sway of `tests/wayland` (one winit output, mode 3840x2160, scale 2; winit
  reports the transform `Flipped180`).
- `hyprctl-version.json`: `hyprctl version -j` from the same Hyprland 0.57.2 VM.
