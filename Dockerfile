# 매매 서버(봇) 이미지 — 웹은 Vercel 에 따로 있음
# 빌드: docker build -t auto-trader-server .
# 실행: docker run -p 8787:8787 -v auto-trader-data:/data -e APP_TOKEN=... auto-trader-server
FROM node:22-slim
WORKDIR /app

# 서버와 core 만 설치 (웹·Capacitor 의존성은 받지 않음)
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/server/package.json packages/server/
RUN npm ci --omit=dev --workspace @auto-trader/server --include-workspace-root=false --no-audit --no-fund

COPY packages/core/src packages/core/src
COPY packages/server/src packages/server/src
COPY packages/server/tsconfig.json packages/server/
COPY tsconfig.base.json ./

# 미리 자바스크립트로 묶어 둠 — tsx 로 실행하면 보조 프로세스와 변환기가 메모리를 더 씀 (512MB 서버)
RUN npx esbuild packages/server/src/index.ts --bundle --platform=node --target=node22 --format=esm \
    --external:fastify --external:@fastify/* --outfile=packages/server/dist/index.js

ENV NODE_ENV=production \
    PORT=8787 \
    DATA_DIR=/data
# 전략·봇 상태·거래 기록이 저장되는 곳 → 호스팅에서 디스크(볼륨)를 여기에 붙일 것
VOLUME /data
EXPOSE 8787
WORKDIR /app/packages/server
CMD ["node", "dist/index.js"]
