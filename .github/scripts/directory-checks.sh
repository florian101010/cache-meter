#!/usr/bin/env bash
# CI tooling, not part of the mod: the file rules of Anthropic's plugin directory that a script can check
# (https://claude.com/docs/plugins/pre-submission-checklist › Files in the plugin folder, › Review what the
# plugin runs and connects to). The directory reads and scans only the plugin folder, plugin/
# (https://claude.com/docs/plugins/submit › Plugin path), so every rule here looks there.
# The portal's Validate runs more; this catches the mechanical ones first.
set -euo pipefail
cd "$(dirname "$0")/../.."

fail=0
files=$(git ls-files plugin)
count=$(printf '%s\n' "$files" | grep -c .)
if ((count > 512)); then echo "more than 512 files ($count): held for a reviewer"; fail=1; fi

text=0
while IFS= read -r f; do
  case "$f" in
    *.png | *.jpg | *.jpeg | *.gif | *.webp | *.woff | *.woff2 | *.ttf | *.otf) continue ;;
    *.ico | *.pdf | *.zip | *.gz | *.tgz | *.exe | *.dll | *.so | *.dylib | *.wasm | *.bin)
      echo "binary file the validator holds: $f"; fail=1; continue ;;
  esac
  size=$(wc -c <"$f")
  text=$((text + size))
  if ((size > 262144)); then echo "over 256 KiB (held for a reviewer): $f ($size bytes)"; fail=1; fi
  # Binary = holds a NUL byte (a file of blank lines is still text).
  nul=$(LC_ALL=C tr -dc '\000' <"$f" | wc -c)
  if ((nul > 0)); then echo "binary content (held for a reviewer): $f"; fail=1; fi
  # Files the directory accepts only from Verified organizations, apart from the mod's own code
  # (its finding "Files outside the allowed list …"): scripts, agent instructions, settings, commands.
  case "$f" in
    *.sh | */CLAUDE.md | */CLAUDE.local.md | */AGENTS.md | */.claude/* | */settings.json | plugin/commands/* | plugin/agents/*)
      echo "file the directory restricts, keep it outside plugin/: $f"; fail=1 ;;
  esac
done <<<"$files"
# "enough text that the files other than images hold at most 500 KiB together"
if ((text > 512000)); then echo "text files in plugin/ hold $text bytes, over 500 KiB"; fail=1; fi

for f in plugin/.npmrc plugin/bunfig.toml plugin/uv.toml; do
  if git ls-files --error-unmatch "$f" >/dev/null 2>&1; then echo "package-source config the validator flags: $f"; fail=1; fi
done
if grep -qE '(^|/)(package-lock\.json|npm-shrinkwrap\.json|bun\.lockb?)$' <<<"$files"; then
  echo "lockfile: Claude Code would install packages (held for a reviewer)"; fail=1
fi
# Leftover merge-conflict markers in any tracked file (a conflicted merge once got committed).
# git grep: 0 = found, 1 = none, anything else = could not search – that must fail, not pass.
rc=0
conflicts=$(git grep -lE '^(<<<<<<<|>>>>>>>)( |$)') || rc=$?
if ((rc == 0)); then echo "merge-conflict markers in: $conflicts"; fail=1; fi
if ((rc > 1)); then echo "could not search for merge-conflict markers"; fail=1; fi

# grep: 0 = found, 1 = none, 2 = could not read – the last must fail, not pass.
rc=0
grep -rEn '\b(npx|bunx|uvx|pnpm dlx|yarn dlx|pipx run|uv run)\b' plugin/hooks/ plugin/.claude-plugin/plugin.json || rc=$?
if ((rc == 0)); then echo "package launcher in the plugin's hooks or manifest"; fail=1; fi
if ((rc > 1)); then echo "could not read plugin/hooks/ or plugin/.claude-plugin/plugin.json"; fail=1; fi

# One README and one license: the copies in plugin/ (what the directory reads and installs) match the
# repository root's (what GitHub shows). The README's links are absolute, so one text serves both.
for f in README.md LICENSE; do
  if ! cmp -s "$f" "plugin/$f"; then echo "plugin/$f differs from $f: copy it (cp $f plugin/$f)"; fail=1; fi
done

python3 - <<'PY' || fail=1
import json, os, sys
os.chdir('plugin')
h = json.load(open('hooks/hooks.json'))
if not (isinstance(h.get('modules'), list) or isinstance(h.get('hooks'), dict)):
    sys.exit('plugin/hooks/hooks.json needs a modules array or a hooks object')
m = json.load(open('.claude-plugin/plugin.json'))
if 'hooks' in m and m['hooks'] in ('./hooks/hooks.json', 'hooks/hooks.json'):
    sys.exit('plugin.json names hooks/hooks.json, which Claude Code loads by itself')
# The icon the directory listing reads (plugins-reference › Directory listing fields): a path inside the
# plugin, an image that exists – validate --strict accepts a missing or non-image file.
icon = m.get('icon')
if icon is not None:
    path = os.path.normpath(icon)
    if path.startswith('..') or os.path.isabs(path):
        sys.exit(f'icon points outside the plugin: {icon}')
    try:
        head = open(path, 'rb').read(8)
    except OSError:
        sys.exit(f'icon file missing: {icon}')
    if head not in (b'\x89PNG\r\n\x1a\n',) and not head.startswith((b'\xff\xd8\xff', b'GIF8', b'RIFF')):
        sys.exit(f'icon is not a PNG, JPEG, GIF or WebP image: {icon}')
PY

if ((fail)); then exit 1; fi
echo "directory file checks: ok ($count files in plugin/, $text bytes of text)"
