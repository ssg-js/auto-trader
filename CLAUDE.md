# Auto Trader — 작업 규칙

Binance 자동매매 서비스. 블록형 전략 빌더 + 백테스트 → 모의투자 → 실전 순서로 검증. 웹과 모바일 앱(Capacitor) 모두 지원.
처음 쓰는 사람도 기능을 이해할 수 있어야 한다 — 화면 문구와 도움말은 한국어, 쉬운 말로.

## 개발 방식

- **먼저 끝까지 구현하고, 써 보면서 고치는 방식.** 요청을 받으면 질문으로 멈추기보다 합리적인 기본값으로 구현하고, 정한 값은 결과 보고에 밝힌다.
- **작업이 끝나면 항상 커밋까지 한다.** 묻지 않는다. 원격(`origin` = github.com/ssg-js/auto-trader)에도 push 한다.
  - 커밋 작성자: `park jinseong <likemath1997@gmail.com>` (이 저장소의 git config 에 설정돼 있음)
  - 커밋 메시지는 한국어. 첫 줄 요약 + 빈 줄 + 변경 내용 목록.
  - `.env`(API 키), `node_modules`, `packages/server/data/` 는 절대 커밋하지 않는다 (`.gitignore` 에 있음).
- 커밋 전 확인: `npm test`, `npm run typecheck` 통과. 화면을 바꿨으면 데스크톱·모바일 폭에서 직접 띄워 확인.

## 구조

```
packages/core    전략 스키마·지표·평가 엔진·백테스트·전략 설명 (서버와 웹이 같이 씀)
packages/server  Fastify API + Binance 연동 + 봇 실행 (모의/실전)
packages/web     React(Vite) 화면, Capacitor 로 iOS/Android 앱
```

- **판단 로직은 하나.** 백테스트·모의투자·실전 모두 `core` 의 `decideOnClose` / `checkRiskExit` 를 쓴다. 모드별 차이는 Broker(주문을 어디로 보내느냐)뿐. 매매 로직을 고칠 땐 core 만 고친다.
- **Binance 호출은 서버에만** (`packages/server/src/binance/`). 웹은 `packages/web/src/api.ts` 로 우리 서버만 부른다 — API 키를 클라이언트에 두지 않기 위해.
- 전략은 순수 JSON (`core/src/types.ts` 의 `Strategy`). 블록 종류: group(AND/OR/NOT) · condition · pattern(캔들) · sequence(단계). 새 지표는 `core/src/indicators.ts` 에 정의 + 계산만 추가하면 UI 에 자동 반영.
- 체결 모델: 봉 마감에 판단 → 다음 봉 시가 체결(미래 참조 없음). 손절·익절은 봉 내부 고가/저가, 같은 봉에서 둘 다면 손절 우선.

## 화면 규칙

- 기능마다 `?` 도움말: 기능 설명은 `web/src/help.ts` 에 추가하고 `<Help topic="..." />` 로 붙인다. 전략 설명은 `core/src/explain.ts` 가 블록에서 자동 생성 (`<StrategyHelp />`).
- 블록 이동: 블록 우측 상단 ⠿ 핸들을 눌러 드래그 → 미리보기(다른 블록이 밀림) → 놓으면 확정, Esc 취소. 트리 이동 로직은 `core/src/tree.ts`, 화면은 `web/src/components/dnd.tsx`. 마우스·터치 모두 Pointer Events.
- 모바일(폭 760px 이하)에서도 쓸 수 있어야 한다: 하단 탭, 도움말 창은 아래에서 올라옴, 블록 메뉴는 우측 상단 고정.
- 실전(LIVE) 관련 화면은 빨간색으로 구분하고, 실제 돈이 나가는 동작에는 확인 단계를 둔다.

## 실전 매매 안전장치 (약화 금지)

`LIVE_TRADING_ENABLED=false` 기본, `BINANCE_TESTNET=true` 기본, `MAX_ORDER_QUOTE` 주문 상한, 실전은 손절 필수 + 확인 문구, 봇은 생성 시점 전략 스냅샷으로 동작, 실전 숏은 미지원(현물 계정).

## 명령어

```bash
npm install
npm run dev          # 서버 :8787 + 웹 :5173
npm test             # core 테스트
npm run typecheck
```
