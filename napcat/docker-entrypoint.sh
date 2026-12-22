#!/usr/bin/env bash
set -euo pipefail

cd /app
token_file=/app/napcat-auth/token
mkdir -p "$(dirname "$token_file")"
if [[ ! -s "$token_file" ]]; then
  umask 077
  od -An -N32 -tx1 /dev/urandom | tr -d ' \n' > "$token_file"
fi
NAPCAT_TOKEN=$(tr -d '\r\n' < "$token_file")
export WEBUI_TOKEN="$NAPCAT_TOKEN"

if [[ ! -f /app/napcat/napcat.mjs ]]; then
  unzip -q /app/NapCat.Shell.zip -d /app/NapCat.Shell
  cp -rf /app/NapCat.Shell/* /app/napcat/
  rm -rf /app/NapCat.Shell
fi

rm -rf /app/napcat/plugins/qq-miniapp-openauth
mkdir -p /app/napcat/plugins
cp -a /opt/qq-farm-bot/qq-miniapp-openauth /app/napcat/plugins/

if ! grep -Fq '"qq-miniapp-openauth"' /app/napcat/napcat.mjs; then
  grep -Fq '"napcat-plugin-qce"' /app/napcat/napcat.mjs || {
    echo "NapCat plugin whitelist marker not found; selected image is incompatible" >&2
    exit 1
  }
  sed -i '0,/"napcat-plugin-qce"/s//"napcat-plugin-qce",\n  "qq-miniapp-openauth"/' /app/napcat/napcat.mjs
fi

plugin_config=/app/napcat/config/plugins/qq-miniapp-openauth/config.json
mkdir -p "$(dirname "$plugin_config")"

NAPCAT_TOKEN="$NAPCAT_TOKEN" node -e '
const fs = require("node:fs");
const file = process.argv[1];
fs.writeFileSync(file, JSON.stringify({ token: process.env.NAPCAT_TOKEN || "" }, null, 2) + "\n", { mode: 0o600 });
' "$plugin_config.tmp"
mv "$plugin_config.tmp" "$plugin_config"
chmod 600 "$plugin_config"

plugins_config=/app/napcat/config/plugins.json
node -e '
const fs = require("node:fs");
const src = process.argv[1];
const dst = process.argv[2];
let obj = {};
try { obj = JSON.parse(fs.readFileSync(src, "utf8")); } catch {}
if (!obj || typeof obj !== "object" || Array.isArray(obj)) obj = {};
obj["qq-miniapp-openauth"] = true;
fs.writeFileSync(dst, JSON.stringify(obj, null, 2) + "\n");
' "$plugins_config" "$plugins_config.tmp"
mv "$plugins_config.tmp" "$plugins_config"

webui_config=/app/napcat/config/webui.json
NAPCAT_TOKEN="$NAPCAT_TOKEN" node -e '
const fs = require("node:fs");
const src = process.argv[1];
const dst = process.argv[2];
let obj = { host: "::", port: 6099, loginRate: 10 };
try { obj = JSON.parse(fs.readFileSync(src, "utf8")); } catch {}
if (!obj || typeof obj !== "object" || Array.isArray(obj)) obj = { host: "::", port: 6099, loginRate: 10 };
obj.token = process.env.NAPCAT_TOKEN || "";
obj.autoLoginAccount = "";
fs.writeFileSync(dst, JSON.stringify(obj, null, 2) + "\n", { mode: 0o600 });
' "$webui_config" "$webui_config.tmp"
mv "$webui_config.tmp" "$webui_config"
chmod 600 "$webui_config"

exec bash /app/entrypoint.sh "$@"
