#!/usr/bin/env bash
# Assemble and cut VREM releases — stable (vX.Y.Z) and weekly snapshot
# (snapshot/YYYY.WW) — straight out of the commit log.
#
# The commit message *is* the release note (commit.md), so cutting a release
# is: prove the gate is green, walk the commit range, publish the bilingual
# entries verbatim, tag. Nobody writes release notes by hand — that is the
# point: an outsider can diff any release against the history that produced
# it, and a note nobody edited cannot lie.
#
# The notes grammar is NOT re-implemented here. The entry pattern, the
# user-facing types and the required locales are read out of
# tool/check/commits.sh at run time — the gate is the specification and this
# script is one consumer of it. If the grammar moves, release.sh follows on
# the next run; if the file or a definition disappears, release.sh refuses
# rather than guess. Second consumer: .github/workflows/release.yml.
#
# Usage:
#   tool/release.sh [--channel stable|snapshot] [--range GITRANGE]
#                   [--tag NAME] [--notes-file PATH] [--tag-file PATH]
#                   [--dry-run] [--cut] [--skip-gate]
#
#   --dry-run  the default and an explicit flag: compute the tag, assemble the
#              notes, create nothing in git.
#   --cut      create the annotated tag on the tip of the range. Publishing
#              the GitHub draft release is release.yml's job; a human presses
#              publish. Cutting is still refused unless the gate is green.
#   --skip-gate skips ONLY tool/verify.sh (emergency hatch; the tests use
#              RELEASE_GATE_CMD instead). The commit-message gate always runs:
#              notes cannot be built from messages the gate would reject.
#   --tag-file writes the derived tag name to a file (for CI to pick up).
#   --notes-file writes the notes there instead of stdout (still written in
#              dry-run, so a plan can be inspected before anyone cuts).
#
# Channels:
#   stable   vX.Y.Z — cut by hand when the lead says go. First stable is
#            v0.1.0; any feat in the range bumps the minor, otherwise the
#            patch. A major bump is an explicit --tag decision.
#   snapshot snapshot/YYYY.WW — the ISO year.week of the range tip's commit
#            date (UTC), so the tag is reproducible from history, not from
#            the wall clock. One snapshot per ISO week; the next week gets
#            the next tag.
#
# Exit 0 = the release could be (or was) cut; exit 1 = refused. A refusal
# never leaves a tag behind.
set -euo pipefail
cd "$(dirname "$0")/.." || exit 1

die() { printf 'release: %s\n' "$1" >&2; exit 1; }
info() { printf '%s\n' "$1" >&2; }

channel=snapshot
range=
tag=
notes_file=
tag_file=
cut=0
skip_gate=0
while [ $# -gt 0 ]; do
  case "$1" in
  --channel) channel="${2:?--channel needs a value}"; shift 2 ;;
  --range) range="${2:?--range needs a value}"; shift 2 ;;
  --tag) tag="${2:?--tag needs a value}"; shift 2 ;;
  --notes-file) notes_file="${2:?--notes-file needs a value}"; shift 2 ;;
  --tag-file) tag_file="${2:?--tag-file needs a value}"; shift 2 ;;
  --dry-run) cut=0; shift ;;
  --cut) cut=1; shift ;;
  --skip-gate) skip_gate=1; shift ;;
  *) die "unknown option: $1 (see the header of tool/release.sh)" ;;
  esac
done

case "$channel" in
stable | snapshot) ;;
*) die "--channel must be stable or snapshot (got '$channel')" ;;
esac

command -v git >/dev/null 2>&1 || die "git is not on PATH"
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || die "not inside a git work tree"

# --- the notes grammar, read from the gate (one grammar, two consumers) ------
CHECK=tool/check/commits.sh
[ -f "$CHECK" ] || die "$CHECK is missing — it carries the notes grammar; refusing to guess"
grab() { sed -n "s/^readonly $1='\(.*\)'$/\1/p" "$CHECK" | head -n 1; }
LINE_RE="$(grab LINE_RE)"
USER_FACING="$(grab USER_FACING)"
REQUIRED_LOCALES="$(grab REQUIRED_LOCALES)"
[ -n "$LINE_RE" ] || die "cannot read LINE_RE from $CHECK — the grammar moved; fix this script"
[ -n "$USER_FACING" ] || die "cannot read USER_FACING from $CHECK"
[ -n "$REQUIRED_LOCALES" ] || die "cannot read REQUIRED_LOCALES from $CHECK"

# --- the range ---------------------------------------------------------------
latest_tag() { # <pattern> — newest matching tag reachable from HEAD, or empty
  git tag --list "$1" --merged HEAD --sort=-v:refname | head -n 1
}

if [ -n "$range" ]; then
  :
else
  # No range given: everything since the newest tag (stable or snapshot,
  # whichever is younger). No tags at all means the whole history — that is
  # what a first stable release is.
  base=
  newest=0
  for t in "$(latest_tag 'v*')" "$(latest_tag 'snapshot/*')"; do
    [ -n "$t" ] || continue
    ts="$(git log -1 --format=%ct "$t")"
    if [ "$ts" -gt "$newest" ]; then newest=$ts; base=$t; fi
  done
  range="${base:+$base..}HEAD"
fi

commits_all="$(git rev-list "$range")" || die "bad range: $range"
[ -n "$commits_all" ] || die "nothing to release: $range holds no commits"
range_tip="$(printf '%s\n' "$commits_all" | head -n 1)"

# --- the gates ---------------------------------------------------------------
# The message gate first: it fails in seconds and the notes cannot even be
# assembled from a range it rejects.
bash "$CHECK" "$range" >&2 || die "the commit-message gate refused $range — the notes cannot be built from it"

if [ "$skip_gate" -eq 0 ]; then
  # RELEASE_GATE_CMD is a test seam: the fixture tests have no verify.sh.
  gate="${RELEASE_GATE_CMD:-bash tool/verify.sh}"
  info "release: gate: $gate"
  bash -c "$gate" || die "the gate is not green — refusing to tag a release nobody should trust"
else
  info "release: SKIPPING the suite gate (--skip-gate) — the message gate still applies"
fi

# --- the tag -----------------------------------------------------------------
if [ -n "$tag" ]; then
  case "$channel" in
  stable)
    printf '%s' "$tag" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$' ||
      die "--tag '$tag' is not vX.Y.Z — a typo'd tag is forever"
    ;;
  snapshot)
    printf '%s' "$tag" | grep -Eq '^snapshot/[0-9]{4}\.[0-9]{2}$' ||
      die "--tag '$tag' is not snapshot/YYYY.WW — a typo'd tag is forever"
    ;;
  esac
elif [ "$channel" = stable ]; then
  last="$(latest_tag 'v*')"
  if [ -z "$last" ]; then
    tag=v0.1.0
  else
    ver="${last#v}"
    major="${ver%%.*}"
    rest="${ver#*.}"
    minor="${rest%%.*}"
    patch="${rest#*.}"
    if git log --format=%s "$range" | grep -Eq '^feat(\(|:)'; then
      tag="v$major.$((minor + 1)).0"
    else
      tag="v$major.$minor.$((patch + 1))"
    fi
  fi
else
  tip_ts="$(git log -1 --format=%ct "$range_tip")"
  # GNU date (`date -d @epoch`) on Linux/CI, BSD date (`date -r epoch`) on macOS.
  week="$(date -u -d "@$tip_ts" +'%G.%V' 2>/dev/null || date -u -r "$tip_ts" +'%G.%V' 2>/dev/null)" ||
    die "cannot derive the ISO week of the tip (GNU or BSD date required)"
  tag="snapshot/$week"
fi

if git rev-parse -q --verify "refs/tags/$tag" >/dev/null; then
  die "tag '$tag' already exists — releases are immutable; cut the next one"
fi

# --- the notes ---------------------------------------------------------------
TSV="$(mktemp)"
NOTES=
trap 'rm -f "$TSV" "$NOTES"' EXIT

n_total=0
n_user=0
n_entries=0
for sha in $(git rev-list --no-merges --reverse "$range"); do
  n_total=$((n_total + 1))
  subject="$(git log -1 --format=%s "$sha")"
  body="$(git log -1 --format=%b "$sha")"
  entries="$(printf '%s\n' "$body" | grep -E "$LINE_RE" || true)"
  if ! printf '%s' "$subject" | grep -Eq "^($USER_FACING)(\(|:)"; then
    continue
  fi
  n_user=$((n_user + 1))
  # Unreachable past the message gate, but the notes are published, so a
  # silent shorter list is the one failure this script must never produce.
  [ -n "$entries" ] ||
    die "$sha ('$subject') is user-facing but has no changelog entries — find out why the gate missed it"
  platform="$(printf '%s\n' "$body" | sed -n 's/^[Pp]latform: *//p' | head -n 1)"
  [ -n "$platform" ] || die "$sha has entries but no Platform: trailer — find out why the gate missed it"
  short="$(git log -1 --format=%h "$sha")"
  while IFS= read -r e; do
    [ -n "$e" ] || continue
    loc="$(printf '%s\n' "$e" | sed -E "s/$LINE_RE/\\2/")"
    text="$(printf '%s\n' "$e" | sed -E "s/$LINE_RE/\\4/")"
    printf '%s\t%s\t%s\t%s\t%s\n' "$loc" "$(printf '%s\n' "$e" | sed -E "s/$LINE_RE/\\1/")" "$platform" "$short" "$text" >>"$TSV"
    n_entries=$((n_entries + 1))
  done <<EOF
$entries
EOF
done

emit_locale() { # <locale> <heading> — one locale's categories, oldest first
  loc="$1"
  heading="$2"
  awk -F'\t' -v l="$loc" '$1 == l { found = 1 } END { print found + 0 }' "$TSV" | grep -q '^1$' || return 0
  printf '## %s\n\n' "$heading"
  for cat_name in New Optimization Fix; do
    awk -F'\t' -v l="$loc" -v c="$cat_name" '$1 == l && $2 == c' "$TSV" |
      while IFS=$'\t' read -r _ _ plat short text; do
        printf -- '- *(%s)* %s — `%s`\n' "$plat" "$text" "$short"
      done
  done
  printf '\n'
}

stamp="$(date -u +'%Y-%m-%d %H:%MZ')"
n_merges="$(git rev-list --merges --count "$range")"

NOTES="$(mktemp)"
{
  printf '# VREM %s\n\n' "$tag"
  if [ "$channel" = stable ]; then
    printf 'Canal estable (stable channel) · corte/cut %s · rango/range `%s` (%s commits' \
      "$stamp" "$range" "$n_total"
  else
    printf 'Instantánea semanal (weekly snapshot) · corte/cut %s · rango/range `%s` (%s commits' \
      "$stamp" "$range" "$n_total"
  fi
  [ "$n_merges" -gt 0 ] && printf ', +%s merges' "$n_merges"
  printf ')\n\n'
  printf '%s\n' '> Las entradas se publican tal como las escribió cada commit — ver commit.md.'
  printf '%s\n\n' '> Entries are published verbatim from the commits that wrote them — see commit.md.'

  emit_locale es-VE 'Novedades (es-VE)'
  emit_locale en-US "What's new (en-US)"
  for loc in $(cut -f1 "$TSV" | sort -u); do
    case " $REQUIRED_LOCALES " in
    *" $loc "*) continue ;;
    esac
    emit_locale "$loc" "Otros idiomas / other languages ($loc)"
  done
  if ! [ -s "$TSV" ]; then
    printf '%s\n' '*Sin cambios visibles para el usuario en este corte.*'
    printf '%s\n\n' '*No user-visible changes in this cut.*'
  fi

  printf '## Commits (%s)\n\n' "$n_total"
  for sha in $(git rev-list --no-merges --reverse "$range"); do
    printf -- '- `%s` %s\n' "$(git log -1 --format=%h "$sha")" "$(git log -1 --format=%s "$sha")"
  done
} >"$NOTES"

if [ -n "$notes_file" ]; then
  cp "$NOTES" "$notes_file"
else
  cat "$NOTES"
fi
rm -f "$NOTES"

info "release: tag       $tag"
info "release: range     $range ($n_total commits, $n_user user-facing, $n_entries entries)"
if [ "$cut" -eq 1 ]; then
  git tag -a "$tag" -m "VREM $tag ($channel release)" "$range_tip"
  info "release: CUT       annotated tag $tag -> $(git rev-parse --short "$range_tip")"
  info "release: next      push nothing by hand — release.yml drafts the GitHub release from this tag"
else
  info "release: DRY-RUN   nothing was created (pass --cut to tag)"
fi
if [ -n "$tag_file" ]; then
  printf '%s\n' "$tag" >"$tag_file"
fi