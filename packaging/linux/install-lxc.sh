#!/bin/sh
# Install the published MMS package as a system service in a Debian or Ubuntu container.
set -eu
umask 022

die() { printf '%s\n' "$*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "Run this installer as root inside the container."
[ -r /etc/os-release ] || die "Debian or Ubuntu is required."
. /etc/os-release
case "$ID" in debian|ubuntu) ;; *) die "Use the npm instructions for this distribution." ;; esac
[ -d /run/systemd/system ] || die "systemd must be running. Use the npm instructions for a foreground install."
for cmd in curl xz sha256sum tar flock useradd systemctl; do
    command -v "$cmd" >/dev/null || die "Required command missing: $cmd"
done

version=0.2.7
node_version=24.23.0
case "$(uname -m)" in
    x86_64) arch=x64; node_sha=2fc22187ff0f84142061112bb34fa8e1f5161172f0735b8aa98ba45917fa2369
        binary_sha=20cde0b1c49e2e26eb1807a4db216f18b015dd4c94e7a04fcab6b1bbaed35ec7 ;;
    aarch64|arm64) arch=arm64; node_sha=2887a787e600588c0bac69748f8544b5627aff1e6957634225e6f59940297d7b
        binary_sha=ebaf02f4cae1bc12b64920702fb2eb6691d96345438f4732505d6c0105c52580 ;;
    *) die "The system installer supports x86_64 and arm64. Use the npm package with a compatible Node.js on other architectures." ;;
esac
package_sha=a2adb02c568d67e5baf30608f2380f92afa2ea217801c920b0a826459a45673e
base=/opt/mms-lxc
runtime="$base/node-$node_version-$arch"
release="$base/mms-$version-node-$node_version-$arch"
service=mms-lxc.service
unit="/etc/systemd/system/$service"
marker='# Installed by the MMS LXC installer'
account=mms-lxc

install -d -m 0755 "$base"
exec 9>"$base/.install.lock"
flock 9
if [ -e "$unit" ] && ! grep -Fxq "$marker" "$unit"; then
    die "An existing $unit is managed separately."
fi
if getent passwd "$account" >/dev/null; then
    [ "$(getent passwd "$account" | cut -d: -f6,7)" = '/var/lib/mms:/usr/sbin/nologin' ] && [ "$(id -u "$account")" != 0 ] ||
        die "The name $account already belongs to another account."
fi

tmp=$(mktemp -d "$base/.install.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
trap 'exit 1' HUP INT TERM
download() {
    curl --fail --silent --show-error --location --retry 3 --proto '=https' --proto-redir '=https' --output "$2" "$1"
}
verify_runtime() {
    [ -f "$1/bin/node" ] && [ ! -L "$1/bin/node" ] &&
    [ "$(stat -c '%u:%a' "$1/bin/node")" = '0:755' ] &&
    (cd "$1" && printf '%s  %s\n' "$binary_sha" bin/node 0d3371e921ea91519c5fb046f169eb2fb3ac3a9cee53d06a7e87604425dc491b LICENSE | sha256sum --status -c -)
}
if [ ! -d "$runtime" ]; then
    install -d -m 0755 "$tmp/node/bin"
    # Older installers put a complete Node distribution in each version folder.
    for old in "$base"/mms-*-node-"$node_version-$arch"/node; do
        if verify_runtime "$old"; then
            ln "$old/bin/node" "$tmp/node/bin/node"
            install -m 0644 "$old/LICENSE" "$tmp/node/LICENSE"
            break
        fi
    done
    if [ ! -e "$tmp/node/bin/node" ]; then
        prefix="node-v$node_version-linux-$arch"
        node_file="$prefix.tar.xz"
        download "https://nodejs.org/dist/v$node_version/$node_file" "$tmp/$node_file"
        (cd "$tmp" && printf '%s  %s\n' "$node_sha" "$node_file" | sha256sum -c -)
        tar --no-same-owner -xJf "$tmp/$node_file" --strip-components=1 -C "$tmp/node" "$prefix/bin/node" "$prefix/LICENSE"
        rm -- "$tmp/$node_file"
    fi
    verify_runtime "$tmp/node" || die "Runtime verification failed."
    mv -T "$tmp/node" "$runtime"
fi
verify_runtime "$runtime" || die "Runtime verification failed."
if [ ! -d "$release" ]; then
    package="mms-mail-secretary-$version.tgz"
    download "https://github.com/ssrihappy/MMS/releases/download/v$version/$package" "$tmp/$package"
    (cd "$tmp" && printf '%s  %s\n' "$package_sha" "$package" | sha256sum -c -)
    install -d -m 0755 "$tmp/release/app"
    tar --no-same-owner -xzf "$tmp/$package" --strip-components=1 -C "$tmp/release/app"
    [ "$("$runtime/bin/node" "$tmp/release/app/bin/mms.mjs" --version)" = "$version" ] || die "MMS version check failed."
    mv -T "$tmp/release" "$release"
fi
if ! getent passwd "$account" >/dev/null; then
    useradd --system --user-group --no-create-home --home-dir /var/lib/mms --shell /usr/sbin/nologin "$account"
fi

install -d -m 0755 "$base/bin"
cat >"$tmp/mms" <<EOF
#!/bin/sh
export MMS_DATA_DIR="\${MMS_DATA_DIR:-/var/lib/mms}"
exec "$runtime/bin/node" "$release/app/bin/mms.mjs" "\$@"
EOF
chmod 0755 "$tmp/mms"
if ! cmp -s "$tmp/mms" "$base/bin/mms"; then
    mv -fT "$tmp/mms" "$base/bin/mms"
fi

cat >"$tmp/unit" <<EOF
$marker
[Unit]
Description=MMS mail workspace
After=network.target

[Service]
Type=exec
User=$account
StateDirectory=mms
StateDirectoryMode=0700
Environment=HOME=/var/lib/mms
Environment=MMS_CLI_PATH=$base/bin/mms
Environment=PATH=$runtime/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=$runtime/bin/node $release/app/bin/mms.mjs start --data-dir /var/lib/mms
Restart=on-failure
RestartSec=5
UMask=0077

[Install]
WantedBy=multi-user.target
EOF

if ! systemctl is-active --quiet "$service"; then
    "$runtime/bin/node" -e "const s=require('node:net').createServer(); s.on('error', e=>{console.error('127.0.0.1:4317',e.message);process.exitCode=1}); s.listen(4317,'127.0.0.1',()=>s.close())"
fi
if ! cmp -s "$tmp/unit" "$unit"; then
    install -m 0644 "$tmp/unit" "$unit"
    systemctl daemon-reload
    systemctl try-restart "$service"
fi
systemctl enable --now "$service"
for i in $(seq 1 90); do
    if systemctl is-active --quiet "$service" && curl --noproxy '*' -fsS --max-time 2 http://127.0.0.1:4317/api/state >/dev/null 2>&1; then
        printf 'MMS %s is ready at http://127.0.0.1:4317\n' "$version"
        exit 0
    fi
    sleep 1
done
die "MMS startup timed out. Check: journalctl -u $service -n 50 --no-pager"
