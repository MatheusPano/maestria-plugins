#!/bin/sh
# Instala o ajudante do bloqueio de sites. Roda uma vez, como root, pelo pkexec
# (o plugin chama: pkexec /bin/sh install.sh USUÁRIO CAMINHO_DO_AJUDANTE).
#
# Copia o ajudante pra /usr/local/sbin, dono root, e deixa só aquele usuário
# rodá-lo pelo sudo sem senha. Mais nada ganha permissão.
set -eu

user="${1:-}"
src="${2:-}"
helper=/usr/local/sbin/maestria-pomodoro-block
rule=/etc/sudoers.d/maestria-pomodoro

case "$user" in
  ''|*[!a-z0-9_-]*) echo "usuário inválido: $user" >&2; exit 2 ;;
esac
id "$user" >/dev/null
[ -f "$src" ] || { echo "ajudante não encontrado: $src" >&2; exit 2; }

install -o root -g root -m 0755 "$src" "$helper"

tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
printf '%s ALL=(root) NOPASSWD: %s\n' "$user" "$helper" > "$tmp"
visudo -cf "$tmp" >/dev/null
install -o root -g root -m 0440 "$tmp" "$rule"
