#!/usr/bin/env bash
# Ubuntu 서버(AWS Lightsail 등)에 매매 서버를 설치·업데이트. 여러 번 실행해도 안전.
# 사용: sudo bash setup.sh        (고정 IP 를 붙인 뒤 실행)
set -euo pipefail

# curl | bash 로 실행해도 끝까지 읽은 뒤 시작하도록 전체를 함수로 감쌈
main() {

REPO=https://github.com/ssg-js/auto-trader.git
DIR=/opt/auto-trader
export DEBIAN_FRONTEND=noninteractive

[ "$(id -u)" = 0 ] || { echo "sudo 로 실행하세요"; exit 1; }

# 작은 서버(512MB)에서 설치 중 메모리가 모자라지 않게 스왑 추가
if [ ! -f /swapfile ]; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

apt-get update -q
apt-get install -yq git curl openssl docker.io docker-compose-v2 docker-buildx unattended-upgrades
systemctl enable --now docker

if [ -d "$DIR/.git" ]; then git -C "$DIR" pull -q --ff-only; else git clone -q "$REPO" "$DIR"; fi
cd "$DIR/deploy"

# 처음 한 번만 만들고, 다시 실행해도 비밀번호·키를 덮어쓰지 않음
if [ ! -f .env ]; then
  ip=$(curl -4fsS https://checkip.amazonaws.com)
  umask 077
  cat > .env <<ENV
SERVER_DOMAIN=${ip//./-}.sslip.io
APP_TOKEN=$(openssl rand -hex 24)
BINANCE_API_KEY=
BINANCE_API_SECRET=
BINANCE_TESTNET=true
LIVE_TRADING_ENABLED=false
MAX_ORDER_QUOTE=100
ENV
fi

docker compose up -d --build --wait --wait-timeout 180
docker image prune -f >/dev/null

echo
echo "완료: https://$(sed -n 's/^SERVER_DOMAIN=//p' .env)"
echo "접속 비밀번호 보기: sudo grep APP_TOKEN $DIR/deploy/.env"
}

main "$@" </dev/null
