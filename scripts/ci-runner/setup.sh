#!/usr/bin/env bash
# D-237. One-time setup of Signet's own CI runner on a fresh Ubuntu 24.04 server (docs/DEPLOY.md "CI runner").
# Run as root with the one-hour token from Settings › Actions › Runners › New self-hosted runner:
#   bash scripts/ci-runner/setup.sh <token>
set -euo pipefail
TOKEN="$1"
REPO_URL="https://github.com/connorsewer/tsi-rfp-platform"
export DEBIAN_FRONTEND=noninteractive

# System updates, security patches applied automatically from now on, and a firewall that only lets SSH in.
apt-get update && apt-get -y upgrade
apt-get install -y curl git jq python3 build-essential unzip ca-certificates unattended-upgrades ufw
dpkg-reconfigure -f noninteractive unattended-upgrades
ufw allow OpenSSH && ufw --force enable

# Login by key only (your Mac's key from step 1).
sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config && systemctl reload ssh

# Node 22 (for the one-off browser libraries below; CI installs its own Node for each run).
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt-get install -y nodejs

# The system libraries the browser checks need. CI can't install these itself on this machine.
npx -y playwright@1.63.0 install-deps chromium

# A plain user that runs the jobs (never root).
id runner >/dev/null 2>&1 || useradd -m -s /bin/bash runner

# GitHub's runner program, latest release, checksum verified.
RELEASE=$(curl -fsSL https://api.github.com/repos/actions/runner/releases/latest)
VER=$(jq -r .tag_name <<< "$RELEASE" | sed 's/^v//')
FILE="actions-runner-linux-x64-${VER}.tar.gz"
SUM=$(jq -r .body <<< "$RELEASE" | grep -oP '(?<=<!-- BEGIN SHA linux-x64 -->)[a-f0-9]{64}' | head -1)
DIR=/home/runner/actions-runner
sudo -u runner mkdir -p "$DIR"
sudo -u runner curl -fsSL -o "$DIR/$FILE" "https://github.com/actions/runner/releases/download/v${VER}/${FILE}"
if [ -n "$SUM" ]; then echo "${SUM}  ${DIR}/${FILE}" | sha256sum -c -; else echo "Note: no checksum in the release notes; the download came over HTTPS from github.com."; fi
sudo -u runner tar xzf "$DIR/$FILE" -C "$DIR" && rm "$DIR/$FILE"
"$DIR/bin/installdependencies.sh"

# Register with the repo and run as a service that starts on boot.
cd "$DIR"
sudo -u runner -H ./config.sh --url "$REPO_URL" --token "$TOKEN" --name signet-ci-1 --labels signet --unattended --replace
./svc.sh install runner && ./svc.sh start

# Weekly tidy so old work folders and caches never fill the disk.
cat > /etc/cron.weekly/runner-tidy <<'TIDY'
#!/bin/sh
find /home/runner/actions-runner/_work/_temp -mindepth 1 -mtime +2 -delete 2>/dev/null || true
find /home/runner/.npm/_cacache -type f -atime +30 -delete 2>/dev/null || true
TIDY
chmod +x /etc/cron.weekly/runner-tidy
echo "Done. The runner should show as Idle on GitHub within a minute."
