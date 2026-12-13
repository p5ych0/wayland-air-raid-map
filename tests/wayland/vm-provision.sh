#!/bin/bash
# SPDX-License-Identifier: MIT
# Provisions the test VM of tests/wayland/vm.sh. Runs once as root in the guest, on the
# first boot of the Arch Linux cloud image (cloud-init made the user "tester").
# - The keyring of the cloud image is old: renew it before the upgrade.
# - The packages: Hyprland, hyprpaper, awww and grim; gjs, libsoup3, pango and cairo
#   (the updater: updater/deps.js, Arch family); gdk-pixbuf2 (tests/lib/pixels.js);
#   waybar (the status bar check); procps-ng (pgrep); seatd (the seat for Hyprland);
#   base-devel, cmake, git, hyprwayland-scanner and wayland-protocols (the hyprpaper
#   build).
# - The test user is in the group "seat" (seatd gives the DRM device to Hyprland), has
#   linger (its user manager starts at boot, as in the container), and the journal is
#   persistent (journalctl --user).
# - hyprpaper from git: makepkg builds the package hyprpaper-git at HYPRPAPER_COMMIT, as
#   the AUR package does. The package goes to /srv/hyprpaper-git; it is not installed.
#   The hyprpaper package (0.8.5) stays installed. session-hyprland.sh puts hyprpaper-git
#   in its place when WAYLAND_TEST_HYPRPAPER=git (only in the disk of that run). The
#   updater finds the in-place fix with "pacman -Q hyprpaper-git" (backends/hyprpaper-check.js):
#   the git build still prints "hyprpaper v0.8.5".
# - cloud-init does not run again: the run overlays boot without the seed.
set -euo pipefail
# The first commit after v0.8.5 that changes the picture in place.
HYPRPAPER_COMMIT=c642b4101c01fa735752c3e747b5b41139c1cb17
pacman-key --init
pacman-key --populate archlinux
pacman -Sy --noconfirm --needed archlinux-keyring
pacman -Su --noconfirm --needed \
    hyprland hyprpaper awww grim gjs libsoup3 pango cairo mesa gdk-pixbuf2 ttf-dejavu \
    waybar procps-ng seatd base-devel cmake git hyprwayland-scanner wayland-protocols
rm -rf /var/cache/pacman/pkg/*
systemctl enable seatd.service sshd.service
usermod -aG seat,video,render,input tester
mkdir -p /var/lib/systemd/linger /var/log/journal
touch /var/lib/systemd/linger/tester

# makepkg does not run as root: the test user builds the package.
build=/var/tmp/hyprpaper-git
rm -rf "$build"
mkdir -p "$build" /srv/hyprpaper-git
cat > "$build/PKGBUILD" <<PKGBUILD
pkgname=hyprpaper-git
pkgver=0
pkgrel=1
pkgdesc='hyprpaper at $HYPRPAPER_COMMIT (the test VM of wayland-air-raid-map)'
arch=(x86_64)
url=https://github.com/hyprwm/hyprpaper
license=(BSD-3-Clause)
provides=(hyprpaper)
conflicts=(hyprpaper)
options=(!debug)
source=('hyprpaper::git+https://github.com/hyprwm/hyprpaper.git#commit=$HYPRPAPER_COMMIT')
sha256sums=(SKIP)
pkgver() {
    cd hyprpaper
    git describe --long --tags | sed 's/^v//;s/\([^-]*-g\)/r\1/;s/-/./g'
}
build() {
    cmake -S hyprpaper -B build -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX=/usr
    cmake --build build -j "\$(nproc)"
}
package() {
    DESTDIR="\$pkgdir" cmake --install build
}
PKGBUILD
chown -R tester: "$build"
(cd "$build" && runuser -u tester -- makepkg --noconfirm) 2>&1 | tee /srv/hyprpaper-git/build.log
cp "$build"/hyprpaper-git-*.pkg.tar.zst /srv/hyprpaper-git/
echo "$HYPRPAPER_COMMIT" > /srv/hyprpaper-git/commit
rm -rf "$build"

systemctl set-default multi-user.target
touch /etc/cloud/cloud-init.disabled
pacman -Q hyprland hyprpaper awww grim gjs mesa seatd waybar linux hyprlang hyprutils hyprtoolkit hyprwire
ls /srv/hyprpaper-git
