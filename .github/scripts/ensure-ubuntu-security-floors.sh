#!/usr/bin/env bash
# Check installed Ubuntu binary packages against their source package's USN floor.
# USN-9466-1 (OpenSSL), USN-9886-1 (curl), USN-9293-1 (Python 3.12),
# USN-9730-1 (glibc), USN-9728-1 (D-Bus), USN-9928-1 (sudo),
# USN-9929-1 (curl follow-up, Jammy/Noble only).
# https://ubuntu.com/security/notices
set -euo pipefail

check_installed() {
    local inventory status package source version floor comparison
    local glibc_seen=0
    stale=()
    inventory="$(dpkg-query -W -f='${db:Status-Abbrev}\t${binary:Package}\t${source:Package}\t${Version}\n')" || return 1
    while IFS=$'\t' read -r status package source version; do
        [[ ${status:1:1} == i ]] || continue
        [[ -n "$source" && -n "$package" && -n "$version" ]] || return 1
        floor="${floors[$source]:-}"
        [[ -n "$floor" ]] || continue
        [[ "$source" != glibc ]] || glibc_seen=1
        printf '%s: %s (minimum %s)\n' "$package" "$version" "$floor"
        if dpkg --compare-versions "$version" lt "$floor"; then
            stale+=("$package")
        else
            comparison=$?
            [[ "$comparison" == 1 ]] || return 1
        fi
    done <<< "$inventory"
    if (( ! glibc_seen )); then
        echo "Unable to verify the installed glibc package group" >&2
        return 1
    fi
}

ensure_ubuntu_security_floors() {
    local os="$1" release="$2"
    local -A floors
    local -a stale
    if [[ "$os" != ubuntu ]]; then
        echo "Expected an Ubuntu runner" >&2
        return 1
    fi
    case "$release" in
        22.04)
            # USN-9293-1 and USN-9728-1 do not apply to Jammy.
            floors=(
                [openssl]=3.0.2-0ubuntu1.31
                [curl]=7.81.0-1ubuntu1.33
                [sudo]=1.9.9-1ubuntu2.9
                [glibc]=2.35-0ubuntu3.19
            )
            ;;
        24.04)
            floors=(
                [openssl]=3.0.13-0ubuntu3.18
                [curl]=8.5.0-2ubuntu10.18
                [sudo]=1.9.15p5-3ubuntu5.24.04.6
                [python3.12]=3.12.3-1ubuntu0.18
                [glibc]=2.39-0ubuntu8.13
                [dbus]=1.14.10-4ubuntu4.2
            )
            ;;
        26.04)
            floors=(
                [openssl]=3.5.5-1ubuntu3.8
                [curl]=8.18.0-1ubuntu2.9
                [sudo]=1.9.17p2-1ubuntu3.4
                [glibc]=2.43-2ubuntu2.8
                [dbus]=1.16.2-2ubuntu4.1
            )
            ;;
        *)
            echo "Unsupported Ubuntu release: $release" >&2
            return 1
            ;;
    esac
    check_installed || return 1
    if (( ${#stale[@]} )); then
        # USN-fixed package versions are security floors, not routine upgrades.
        # Keep APT's normal signature checks; never perform a full upgrade.
        sudo apt-get -o Acquire::Retries=3 -o APT::Update::Error-Mode=any update || return 1
        sudo env DEBIAN_FRONTEND=noninteractive apt-get -y --only-upgrade \
            --no-install-recommends --no-remove install "${stale[@]}" || return 1
        check_installed || return 1
        if (( ${#stale[@]} )); then
            echo "Installed packages remain below the advisory floors" >&2
            return 1
        fi
        echo "Package floors verified after upgrade. Existing processes may still need restarting; prefer patched runner images."
    else
        echo "Installed package floors verified; no upgrade needed."
    fi
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
    # shellcheck source=/dev/null
    source /etc/os-release
    ensure_ubuntu_security_floors "${ID:-}" "${VERSION_ID:-}"
fi
