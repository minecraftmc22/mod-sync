#!/usr/bin/env python3
"""Build the mod-sync release zip from tracked files (repo-only files excluded)."""

import hashlib
import json
import os
import re
import subprocess
import sys
import zipfile

EXCLUDE_FILES = {'README.md', 'preview.png', '.gitattributes', '.gitignore'}
EXCLUDE_DIRS = ('.github/',)
REQUIRED = ['mod.json', 'main.cjs', 'client.mjs', 'LICENSE']


def fail(message):
    print(f'error: {message}', file=sys.stderr)
    sys.exit(1)


def main():
    if len(sys.argv) != 2:
        fail('usage: build-release-zip.py <version>')
    version = sys.argv[1]
    if not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', version):
        fail(f'invalid version: {version}')

    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    manifest_path = os.path.join(root, 'mod.json')
    with open(manifest_path, encoding='utf-8') as handle:
        manifest = json.load(handle)
    if str(manifest.get('version', '')) != version:
        fail(f"mod.json version {manifest.get('version')} does not match release version {version}")

    client_path = os.path.join(root, 'client.mjs')
    with open(client_path, encoding='utf-8') as handle:
        client = handle.read()
    match = re.search(r"MOD_VERSION = '([^']+)'", client)
    if not match or match.group(1) != version:
        fail(f"client.mjs MOD_VERSION {match.group(1) if match else '?'} does not match release version {version}")

    raw = subprocess.check_output(['git', '-C', root, 'ls-files', '-z'])
    tracked = [name for name in raw.decode('utf-8').split('\0') if name]
    selected = []
    for relative in tracked:
        if relative in EXCLUDE_FILES or relative.startswith(EXCLUDE_DIRS):
            continue
        full = os.path.join(root, *relative.split('/'))
        if not os.path.isfile(full):
            fail(f'tracked file missing: {relative}')
        selected.append(relative)
    selected.sort()

    missing = [name for name in REQUIRED if name not in selected]
    if missing:
        fail(f'missing required files: {", ".join(missing)}')

    out_dir = os.environ.get('DIST_DIR') or os.path.join(root, 'dist')
    os.makedirs(out_dir, exist_ok=True)
    asset_name = f'mod-sync-{version}.zip'
    asset_path = os.path.join(out_dir, asset_name)
    with zipfile.ZipFile(asset_path, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for relative in selected:
            info = zipfile.ZipInfo(relative, date_time=(1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o100644 << 16
            with open(os.path.join(root, *relative.split('/')), 'rb') as handle:
                archive.writestr(info, handle.read(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)

    with open(asset_path, 'rb') as handle:
        data = handle.read()
    digest = hashlib.sha256(data).hexdigest()
    print(f'zip: {asset_name} files: {len(selected)} bytes: {len(data)} sha256: {digest}')
    print('contents: ' + ', '.join(selected))


if __name__ == '__main__':
    main()
