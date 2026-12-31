#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ $(uname -s) == Linux && $EUID != 0 ]] || { echo '请在 Linux 使用普通用户安装，不要 sudo。' >&2; exit 1; }
export PATH="$HOME/.local/bin:$PATH"
unset SIMPOST_CONFIG_DIR SIMPOST_DATA_DIR
root=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
cd -- "$root"
node=$(command -v node)
node -e 'const [a,b]=process.versions.node.split(".").map(Number); if(a<22||a===22&&b<16)throw new Error("需要 Node 22.16+，推荐 Node 24 LTS")'
for cmd in npm systemctl; do command -v "$cmd" >/dev/null; done
[[ $# -le 3 && ( $# -lt 3 || ${3:-} == --http-only ) ]] || { echo '用法：install.sh [IP] [前缀位数] [--http-only]' >&2; exit 1; }
for path in "$root" "$node" "$HOME"; do
  [[ $path =~ ^/[a-zA-Z0-9._/-]+$ ]] || { echo '自动安装仅支持英文、数字及 . _ / - 路径。' >&2; exit 1; }
done
unit="$HOME/.config/systemd/user/simpost.service"
if [[ -e $unit || -L $unit ]]; then echo '已有 simpost.service，不自动覆盖，请参考升级说明。' >&2; exit 1; fi
systemctl --user show-environment >/dev/null
npm ci --omit=dev --ignore-scripts --no-fund --no-audit
if [[ ! -e $HOME/.config/simpost/config.json ]]; then
  "$node" src/admin.js init "$@"
else
  echo '保留已有配置，忽略命令行 IP 和子网参数。'
  "$node" src/admin.js enable-mcp
fi
mkdir -p "$(dirname "$unit")"
set -C
printf '%s\n' '[Unit]' 'Description=Simpost private SMS hub' 'After=network-online.target' 'StartLimitIntervalSec=0' \
  '' '[Service]' 'Type=simple' "WorkingDirectory=$root" "ExecStart=$node $root/src/server.js" \
  "Environment=PATH=$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin" 'UMask=0077' 'NoNewPrivileges=true' \
  'Restart=on-failure' 'RestartSec=15' 'TimeoutStopSec=25' 'LimitCORE=0' \
  '' '[Install]' 'WantedBy=default.target' > "$unit"
systemctl --user daemon-reload
systemctl --user enable --now simpost.service
"$node" deploy/check-mcp.js --wait
if [[ -n ${SIMPOST_MCP_CLIENT_CONFIG:-} ]]; then
  "$node" deploy/connect-mcp.js "$SIMPOST_MCP_CLIENT_CONFIG"
fi
systemctl --user --no-pager status simpost.service
echo '请确认 loginctl show-user "$USER" -p Linger 显示 yes，确保注销后和开机时仍自动运行。'
