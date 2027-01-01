# Auto Trader — 작업 규칙

Binance 자동매매 서비스. 블록형 전략 빌더 + 백테스트 → 모의투자 → 실전 순서로 검증. 웹과 모바일 앱(Capacitor) 모두 지원.
처음 쓰는 사람도 기능을 이해할 수 있어야 한다 — 화면 문구와 도움말은 한국어, 쉬운 말로.

## 개발 방식

- **먼저 끝까지 구현하고, 써 보면서 고치는 방식.** 요청을 받으면 질문으로 멈추기보다 합리적인 기본값으로 구현하고, 정한 값은 결과 보고에 밝힌다.
- **작업은 브랜치 → PR → 병합.** `master` 에 직접 커밋·push 하지 않는다. 묻지 않고 끝까지 진행한다.
  1. `master` 최신으로 받은 뒤 작업 브랜치 생성 (`feat/…`, `fix/…`, `docs/…` 등 영어 짧은 이름)
  2. 커밋 → 브랜치 push → `gh pr create` (제목·설명 한국어: 문제/원인, 변경 내용, 확인한 것)
  3. PR 점검(Vercel 미리보기 등) 통과 확인 후 `gh pr merge --merge --delete-branch`, 로컬 `master` 로 돌아와 pull
  4. `master` 병합 = 운영(Vercel) 자동 배포. 웹을 바꿨으면 배포 후 운영 주소에서 한 번 확인
  - 원격: `origin` = github.com/ssg-js/auto-trader
  - 커밋 작성자: `park jinseong <likemath1997@gmail.com>` (이 저장소의 git config 에 설정돼 있음)
  - 커밋 메시지는 한국어. 첫 줄 요약 + 빈 줄 + 변경 내용 목록.
  - `.env`(API 키), `node_modules`, `packages/server/data/` 는 절대 커밋하지 않는다 (`.gitignore` 에 있음).
- **버전(SemVer, `MAJOR.MINOR.PATCH`)**: 루트 `package.json` 의 `version` 한 곳에서만 관리. 화면·엔진·서버를 바꾸는 PR 마다 같이 올린다 — `npm version <minor|patch> --no-git-tag-version`.
  - PATCH: 버그 수정·문구·모양 / MINOR: 기능 추가 / MAJOR: 큰 단계. 1.x = 백테스트·모의투자, **2.0.0 = 봇 실제 매매 개방**(사용자가 정함). 문서만 바꾸면 올리지 않는다.
  - 병합 후 `master` 에서 `git tag v<버전> && git push origin v<버전>`.
  - 새 배포 안내: 빌드가 만드는 `/version.json` 과 열린 화면의 build 값이 다르면 "새 버전" 안내를 띄우고 사용자가 새로고침 (`vite.config.ts`, `web/src/local/update.ts`, `components/UpdateNotice.tsx`). 자동 새로고침은 하지 않는다.
- 커밋 전 확인: `npm test`, `npm run typecheck` 통과. 화면을 바꿨으면 데스크톱·모바일 폭에서 직접 띄워 확인.

## 구조

```
packages/core    전략 스키마·지표·평가 엔진·백테스트·전략 설명 (서버와 웹이 같이 씀)
packages/server  Fastify API + Binance 연동 + 봇 실행 (모의/실전)
packages/web     React(Vite) 화면, Capacitor 로 iOS/Android 앱
```

- **판단 로직은 하나.** 백테스트·모의투자·실전 모두 `core` 의 `decideOnClose` / `checkRiskExit` 를 쓴다. 모드별 차이는 Broker(주문을 어디로 보내느냐)뿐. 매매 로직을 고칠 땐 core 만 고친다.
- **API 키가 필요한 Binance 호출(주문·잔고)은 서버에만** (`packages/server/src/binance/`). 웹은 `packages/web/src/api.ts` 를 거친다 — API 키를 클라이언트에 두지 않기 위해.
  - 예외: 공개 시세(캔들·종목 목록, 키 불필요)는 `core/src/market.ts` 에 있고 서버와 브라우저 모드가 같이 쓴다. 요청 함수만 주입(서버: api.binance.com + 재시도, 브라우저: data-api.binance.vision).
- **두 가지 동작 방식** (`connection.browserMode`):
  - 전략 목록·백테스트는 두 방식 모두 **항상 이 기기(localStorage + 브라우저 계산)**. 서버에 연결해도 목록이 바뀌면 안 된다. 봇에 쓸 전략만 봇 화면(`components/BotStrategyPicker.tsx`)에서 골라 서버에 올린다(`api.uploadStrategy`).
  - 서버 모드: 우리 서버(`/api`)에 연결. 봇(모의/실전)까지 사용. 서버는 봇 전용(512MB) — 서버에 백테스트 API 를 두지 않는다.
  - 브라우저 모드: `VITE_STANDALONE=1` 빌드 + 설정에 서버 주소 없음. 전략은 localStorage, 백테스트는 브라우저에서 core 로 실행 (`web/src/local/backend.ts`). 봇은 안 됨(안내 화면).
  - 백테스트 실행 흐름(종목 고르기→캔들→계산)은 `core` 의 `runBacktestJob`, 전략 저장 전 처리는 `prepareStrategySave`(두 모드 공용).
  - 진행률: 계산은 `runPortfolioBacktestSliced` 로 나눠 돌려 화면이 멈추지 않음(결과는 `runPortfolioBacktest` 와 같음).
  - 로그인·기기 간 동기화: Google 로그인(OIDC, `openid` 만 요청)하면 저장·삭제·목록 열기·앱 복귀 때 `/api/sync` 와 맞춘다. 함수는 저장소 루트 `api/`(Vercel 함수 + Upstash Redis): `auth/login·callback·me·logout`, `sync`, 공용 `_lib.ts`·`_google.ts`. 합치는 규칙은 `core/src/sync.ts` 의 `mergeSync` 하나(전략 단위로 나중 저장 우선, 지운 기록 포함) — 함수와 브라우저가 같이 씀. 화면은 `web/src/local/sync.ts`, `components/AccountCard.tsx`.
  - 저장소에는 계정 id(sha256(Google 사용자 번호)) → 전략, sha256(세션 토큰) → 계정 id 만 둔다. 봇 보기를 연결했으면 봇 서버 주소도(`botview:<계정 id>`). 이메일·Google 토큰·APP_TOKEN 은 저장하지 않는다(계정이 뚫려도 봇은 못 건드리게). 세션은 HttpOnly 쿠키.
  - 로그인으로 봇 보기(**보기 전용**, 약화 금지): `api/bot-view.ts` 가 5분짜리 출입증을 서명(`BOT_VIEW_PRIVATE_KEY`, Ed25519)하고 봇 서버 `server/src/viewer.ts` 가 공개키로 확인해 `VIEW_ROUTES` 의 GET 만 허용. 만들기·시작·중지·청산·삭제는 항상 APP_TOKEN. 웹은 `web/src/local/botView.ts`, `connection.viewOnly`. 계정에서 받은 주소로 이 기기의 APP_TOKEN 을 보내거나 서버 주소 칸을 자동으로 채우지 않는다(주소가 바꿔치기되면 비밀번호가 샌다).
  - 환경변수(Vercel, Secret): `KV_REST_API_URL`/`KV_REST_API_TOKEN`, `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`, `BOT_VIEW_PRIVATE_KEY`(Production 만. 바꾸면 봇 보기를 다시 연결해야 함). 로그인 주소는 `PUBLIC_ORIGIN`(기본: 운영 주소) 고정 — 주소를 바꾸면 Google 콘솔의 리디렉션 URI 도 같이. `api/` 는 ES 모듈(`api/package.json` type=module)이라 `.js` 확장자로 import 해야 Vercel 에서 실행됨. PR 미리보기 주소에서는 로그인이 안 된다.
- 전략은 순수 JSON (`core/src/types.ts` 의 `Strategy`). 블록 종류: group(AND/OR/NOT) · condition · pattern(캔들) · sequence(단계). 새 지표는 `core/src/indicators.ts` 에 정의 + 계산만 추가하면 UI 에 자동 반영.
- AI로 전략 만들기(`/strategies/ai`): AI 에 직접 연결하지 않고, 보낼 글을 복사해 주고 답변(JSON)을 붙여넣게 한다. 글(`aiStrategyPrompt`)과 읽기·검사(`parseStrategyJson`)는 `core/src/ai.ts`. 전략 형식(블록·값·청산 필드)을 바꾸면 이 파일의 설명과 읽기도 같이 고친다(지표 목록은 자동). 편집 화면의 JSON 칸도 같은 `parseStrategyJson` 을 쓴다.
- 준비 구간: 백테스트는 기간 시작 전 과거 봉을 `warmupBars(strategy)` 만큼 더 받아 지표·단계 상태만 진행(`tradeFrom`), 봇도 그만큼 받아 둔다. 일 단위 지표(당일 등락률·상대 거래량)는 하루 = UTC 0시(한국 9시) 기준.
- 체결 모델: 봉 마감에 판단 → 다음 봉 시가 체결(미래 참조 없음). 손절·익절은 봉 내부 고가/저가, 같은 봉에서 둘 다면 손절 우선.
- 분할 익절(`exit.partial`): 한 번만, 최종 익절보다 가까운 곳에서 일부를 판다. `checkRiskExit` 가 `portion` 을 돌려주면 `applyPartial` 로 포지션을 고치고(본전 손절), 다 정리될 때 `closedTrade` 가 거래 1건으로 합친다 — 백테스트·봇 공용. 실전은 예약 손절 취소 → 일부 매도 → 남은 수량에 손절 다시 걸기, 나눈 조각이 최소 주문 금액에 못 미치면 사지 않는다.

## 화면 규칙

- 기능마다 `?` 도움말: 기능 설명은 `web/src/help.ts` 에 추가하고 `<Help topic="..." />` 로 붙인다. 전략 설명은 `core/src/explain.ts` 가 블록에서 자동 생성 (`<StrategyHelp />`).
- 블록 이동: 블록 왼쪽 위 ⠿ 핸들을 눌러 드래그 → 미리보기(다른 블록이 밀림) → 놓으면 확정, Esc 취소. 트리 이동 로직은 `core/src/tree.ts`, 화면은 `web/src/components/dnd.tsx`. 마우스·터치 모두 Pointer Events.
- 모바일(폭 760px 이하)에서도 쓸 수 있어야 한다: 하단 탭, 도움말 창은 아래에서 올라옴, 블록 메뉴(복제·끄기·삭제)는 우측 상단 고정, 삭제는 맨 오른쪽 + 한 번 더 확인.
- 실전(LIVE) 관련 화면은 빨간색으로 구분하고, 실제 돈이 나가는 동작에는 확인 단계를 둔다.

## 실전 매매 안전장치 (약화 금지)

`LIVE_TRADING_ENABLED=false` 기본, `BINANCE_TESTNET=true` 기본, `MAX_ORDER_QUOTE` 주문 상한, 실전은 손절 필수 + 확인 문구, 봇은 생성 시점 전략 스냅샷으로 동작, 실전 숏은 미지원(현물 계정).

- **손절은 거래소에도 건다.** 실전 매수 직후 손절(·익절 OCO)을 Binance 에 걸어 서버가 꺼져도 손절된다(`Guard`, `runner.ts` 의 `placeGuard`). 걸 수 없는 종목·금액이면 사지 않는다. 20초마다(`tend`) 체결·취소를 확인하고 빠졌으면 다시 건다. 가격은 core 의 `riskLevels` (= `checkRiskExit` 와 같은 기준).
- **주문은 두 번 보내지 않는다.** 보내기 전에 주문 번호를 디스크에 남기고(`bot.pending`), 응답이 끊기면 다시 보내지 말고 같은 번호로 조회한다. 결과를 모르는 동안 그 종목은 새 주문 금지. (Binance 는 체결이 끝난 주문 번호를 다시 받아 주므로 번호만으로는 중복이 안 막힌다)
- **다시 켜면 거래소와 맞춘다** (`reconcile`): 결과 모르는 주문, 꺼진 동안 체결된 손절, 실제 잔고.
- **보유 종목이 있는 봇 중지**는 `finish`(새 진입만 멈춤) · `close`(모두 팔고 중지, 못 팔면 중지 안 함) · `keep`(그대로). 코인을 들고 있는 실전 봇은 삭제 거부.
- 이 부분을 고치면 `packages/server/test/`(가짜 거래소로 사고 상황 재현) 를 통과해야 한다. 테스트는 실제 네트워크로 주문하지 않는다.

## 배포

- 웹: Vercel (저장소 루트 `vercel.json`, `npm run build:vercel` → `packages/web/dist`). 브라우저 모드로 동작하므로 서버 없이 백테스트까지 됨.
  - 주소: https://auto-trader-rust.vercel.app (프로젝트 park-jinseongs-projects/auto-trader). 배포: `npx vercel@latest deploy --prod` (전역 CLI 43 은 너무 오래돼 거부됨). 업로드 제외 목록은 `.vercelignore`.
- 모바일: 같은 주소를 휴대폰 브라우저로 열고 "홈 화면에 추가" 하면 앱처럼 실행 (PWA, `web/public/manifest.webmanifest` + 아이콘). 네이티브 앱은 Capacitor.
- 매매 서버(봇)는 상시 실행이 필요해 Vercel(서버리스)에 올리지 않는다. 저장소 루트 `Dockerfile` 로 별도 호스팅(아시아 지역 — 미국은 Binance 차단) + `/data` 볼륨, 웹 설정 화면에서 주소·APP_TOKEN 연결.
  - 호스팅: AWS Lightsail 서울 (고정 IP — 실전 API 키 IP 제한용). `deploy/setup.sh` 로 설치·업데이트, `deploy/docker-compose.yml` = 서버 + Caddy(https). 병합해도 자동 배포 안 됨, 서버에서 스크립트 재실행.
  - 서버는 메모리 412MB(다른 프로그램이 약 150MB 사용). 이미지는 esbuild 로 미리 묶어 `node` 로 바로 실행한다 (tsx 로 실행하면 약 80MB 더 씀). 부하 시험은 운영 서버에서 하지 말고 Docker 에 `--memory 250m` 을 걸어서 한다.
  - 운영 모드(`NODE_ENV=production`)·실전 켜짐이면 APP_TOKEN 16자 이상 없이는 시작 거부, CORS 는 `ALLOWED_ORIGINS`(기본: Vercel 웹 + 앱). 이 둘도 약화 금지.

## 명령어

```bash
npm install
npm run dev          # 서버 :8787 + 웹 :5173
npm test             # core + 서버(가짜 거래소) 테스트
npm run typecheck
npm run build:vercel # 브라우저 모드 빌드 (Vercel 과 같은 결과물)
```
