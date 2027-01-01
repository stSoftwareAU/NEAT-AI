#!/bin/sh
# Stands in for NEAT-AI-scorer's program in the tests, which tell it by the
# environment what to do:
#
#   FAKE_HELP     what --help says
#   FAKE_LOG      a file that gets a line for each call and each verdict
#   FAKE_ERRORS   the errors, as in "first=0.5 second=0.7". The others get 0.5
#   FAKE_RECORDS  how many records there are, 4 unless given
#   FAKE_CRASH    a complaint to fail with
#   FAKE_ANSWER   an answer to give in place of the scores
#   FAKE_PAUSE    the seconds to wait first
#   FAKE_COHORT   what to say of the creatures of a call with --cohort
#   FAKE_REFUSED  the creatures to refuse, as in "first second"
set -eu

if [ "${1-}" = --help ]; then
  usual="--cost <NAME> --output-weights <W1,W2,...> --race-stdio"
  printf '%s\n' "${FAKE_HELP-$usual}"
  exit 0
fi

log() {
  [ -z "${FAKE_LOG-}" ] || printf '%s\n' "$*" >> "$FAKE_LOG"
}

racing=
folder=
for argument in "$@"; do
  [ "$argument" != --race-stdio ] || racing=yes
  # The folder with the creatures comes before the one with the data.
  creatures=$folder
  folder=$argument
done
log "$@"
case " $* " in
  *" --cohort "*) [ -z "${FAKE_COHORT-}" ] || printf '[cohort] %s\n' "$FAKE_COHORT" >&2 ;;
esac

[ -z "${FAKE_PAUSE-}" ] || exec sleep "$FAKE_PAUSE"
if [ -n "${FAKE_CRASH-}" ]; then
  printf '%s\n' "$FAKE_CRASH" >&2
  exit 3
fi
if [ -n "${FAKE_ANSWER-}" ]; then
  printf '%s\n' "$FAKE_ANSWER"
  exit 0
fi

# Prints the error of the creature $1.
error_of() {
  for pair in ${FAKE_ERRORS-}; do
    if [ "${pair%%=*}" = "$1" ]; then
      printf '%s' "${pair#*=}"
      return
    fi
  done
  printf 0.5
}

records=${FAKE_RECORDS-4}
half=$((records / 2))
verdict=
if [ -n "$racing" ]; then
  partials=
  index=0
  for file in "$creatures"/*.json; do
    name=$(basename "$file" .json)
    partials="$partials,{\"index\":$index,\"key\":\"$name\",\"partialError\":$(error_of "$name"),\"recordsScored\":$half}"
    index=$((index + 1))
  done
  printf '{"racing":"chunk","chunk":1,"partials":[%s]}\n' "${partials#,}"
  read -r verdict
  log "$verdict"
fi

# The places of the creatures to give up, as in ",1,3,".
given_up=${verdict##*\[}
given_up=,${given_up%%\]*},
answer=
index=0
status=0
for file in "$creatures"/*.json; do
  name=$(basename "$file" .json)
  case " ${FAKE_REFUSED-} " in
    *" $name "*)
      answer="$answer,\"$name\":{\"failed\":true,\"reason\":\"compile\",\"message\":\"it is broken\"}"
      index=$((index + 1))
      status=3
      continue
      ;;
  esac
  count=$records
  case $given_up in
    *",$index,"*) count=$half ;;
  esac
  answer="$answer,\"$name\":{\"score\":0,\"error\":$(error_of "$name"),\"recordCount\":$count}"
  index=$((index + 1))
done
printf '{%s}\n' "${answer#,}"
exit "$status"
