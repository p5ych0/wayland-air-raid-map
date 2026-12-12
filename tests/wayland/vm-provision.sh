#!/bin/bash
# SPDX-License-Identifier: MIT
# Provisions the test VM of tests/wayland/vm.sh. Runs once as root in the guest, on the
# first boot of the Arch Linux cloud image (cloud-init made the user "tester").
# - The keyring of the cloud image is old: renew it before the upgrade.
# - The packages: Hyprland, hyprpaper, awww and grim; gjs, libsoup3, pango and cairo
#   (the updater: updater/deps.js, Arch family); gdk-pixbuf2 (tests/lib/pixels.js);
#   waybar (the status bar check); procps-ng (pgrep); seatd (the seat for Hyprland).
# - The test user is in the group "seat" (seatd gives the DRM device to Hyprland), has
#   linger (its user manager starts at boot, as in the container), and the journal is
#   persistent (journalctl --user).
# - cloud-init does not run again: the run overlays boot without the seed.
set -euo pipefail
pacman-key --init
pacman-key --populate archlinux
pacman -Sy --noconfirm --needed archlinux-keyring
pacman -Su --noconfirm --needed \
    hyprland hyprpaper awww grim gjs libsoup3 pango cairo mesa gdk-pixbuf2 ttf-dejavu \
    waybar procps-ng seatd
rm -rf /var/cache/pacman/pkg/*
systemctl enable seatd.service sshd.service
usermod -aG seat,video,render,input tester
mkdir -p /var/lib/systemd/linger /var/log/journal
touch /var/lib/systemd/linger/tester
systemctl set-default multi-user.target
touch /etc/cloud/cloud-init.disabled
pacman -Q hyprland hyprpaper awww grim gjs mesa seatd waybar linux
