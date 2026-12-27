# Auto Trader

Binance 자동매매 서비스. 블록을 조립하듯 매수·매도 규칙을 만들고, **백테스트 → 모의투자 → 실전** 순서로 안전하게 검증한 뒤 실제 자금을 넣는 것이 목표입니다.

```
                ┌──────────────────────────── @auto-trader/core (공유) ───────────────────────────┐
                │  전략 스키마(JSON) · 지표 · 규칙 평가 엔진 · 백테스트 · 성과 지표                    │
                └───────────────▲───────────────────────────────▲───────────────────────────────┘
                                │                               │
     ┌──────────────────────────┴───────────┐     ┌─────────────┴────────────────────────────────┐
     │ web  (React + Vite)                  │     │ server  (Node + Fastify)                      │
     │  · 블록형 전략 빌더                    │ ←→  │  · REST /api  +  WebSocket /ws                │
     │  · 백테스트 결과 / 차트                │     │  · BotRunner ─┬─ PaperBroker  (가상 자산)       │
     │  · 봇 모니터링 (규칙 실시간 참/거짓)    │     │               └─ BinanceBroker(실전 주문)      │
     │  · Capacitor → iOS / Android 앱      │     │  · Binance REST(과거시세) / WS(실시간 kline)    │
     └──────────────────────────────────────┘     └───────────────────────────────────────────────┘
```

핵심 설계: **판단 로직은 하나**. 백테스트, 모의투자, 실전이 모두 `core` 의 같은 평가 엔진(`decideOnClose`, `checkRiskExit`)을 쓰고, 달라지는 건 "주문을 어디로 보내느냐"(Broker) 뿐입니다. 그래서 백테스트에서 본 동작이 실전에서도 그대로 재현됩니다.

## 모드

| 모드 | 데이터 | 자산 | 용도 |
|---|---|---|---|
| 백테스트 | Binance 과거 캔들 (또는 오프라인용 합성 데이터) | 가상 | 과거 기간으로 로직 검증, 성과 지표 |
| 모의투자 (paper) | Binance 실시간 WS 시세 | 가상 | 시간이 흐르며 실제 시장에서 검증 |
| 실전 (live) | 실시간 시세 | 내 Binance 계정 | `BINANCE_TESTNET=true` 로 먼저 테스트넷 검증 |

## 전략 = 플로우차트형 블록 (JSON)

```jsonc
{
  "symbol": "BTCUSDT", "timeframe": "1h", "side": "long",
  "entry": {
    "rule": { "type": "group", "op": "AND", "children": [
      { "type": "condition", "left": {"kind":"indicator","indicator":{"type":"RSI","params":{"period":14}}},
        "comparator": "crossesAbove", "right": {"kind":"value","value":30} },
      { "type": "condition", "left": {"kind":"price","field":"close"},
        "comparator": ">", "right": {"kind":"indicator","indicator":{"type":"EMA","params":{"period":200}}} }
    ]},
    "sizing": { "type": "percentOfEquity", "value": 25 }
  },
  "exit": { "rule": { "type":"group","op":"OR","children":[ /* ... */ ] },
            "takeProfitPct": 6, "stopLossPct": 3, "trailingStopPct": null }
}
```

- 블록: `group`(AND/OR, NOT, 무한 중첩) / `condition`(좌변 · 비교 · 우변) / `pattern`(캔들 모양) / `sequence`(단계·순서)
- 캔들 패턴: 양봉, 음봉, 상승·하락 장악형, n개 연속 양봉·음봉 (각각 "n 봉 전" 기준 가능)
- 단계(순서) 블록: "1단계가 나온 **다음 캔들부터** 2단계, 그 뒤 3단계…" 를 기다림. 단계별 "이전 단계 후 n봉 이내" 제한, 기다리는 중 1단계가 다시 나오면 처음부터. 봇은 진행 상태를 저장해 재시작해도 이어감
- 롱/숏: 숏은 백테스트·모의투자에서 동작 (실전 숏은 선물 지원 후)
- 손절: 진입가 대비 % 또는 **구조적 손절**(신호 봉에서 계산한 가격, 예: 최근 2봉 최저가 = 두 번째 바닥) / 익절: % 또는 **손익비 R 배수**
- 피연산자: 지표(SMA, EMA, RSI, MACD, 볼린저, ATR, 스토캐스틱, 거래량MA) · 가격 · 고정값 · 포지션 상태(수익률, 보유 봉 수, 고점대비 하락 — 청산 전용), 각각 "n 봉 전" 참조 가능
- 비교: `> >= < <=`, `crossesAbove`, `crossesBelow`
- 지표 추가는 `packages/core/src/indicators.ts` 에 정의 + 계산 함수만 넣으면 UI 팔레트에도 자동 반영

템플릿 "RSI 쌍바닥 / 쌍봉 (로스 카메론)": RSI 30↓ + (하락 장악형 또는 음봉 3연속) + 볼린저 하단 밖 종가 → 상승 장악형 → 두 번째 바닥이 밴드 안 + 상승 장악형 → 진입, 손절 두 번째 바닥 저가, 목표 3R. 숏은 반대. 백테스트 차트에 단계(노란 숫자)·진입·손절/목표 점선이 표시됩니다.

체결 모델 (미래 참조 방지): 봉 **마감**에 규칙 평가 → **다음 봉 시가**에 체결. 손절/트레일링/익절은 봉 내부 고가·저가로 판정하며 같은 봉에서 둘 다 가능하면 보수적으로 손절 우선. 수수료·슬리피지 반영.

## 실행

```bash
npm install
cp packages/server/.env.example packages/server/.env   # 필요 시 수정
npm run dev            # 서버 :8787 + 웹 :5173
npm test               # core 단위 테스트 (지표, 교차, 체결 타이밍, 손익 정합성)
npm run typecheck
```

브라우저에서 http://localhost:5173 → 템플릿으로 전략 생성 → 백테스트 → 모의투자.
같은 Wi-Fi 의 휴대폰에서 `http://<PC IP>:5173` 으로도 접속됩니다.

### 웹 배포 (Vercel)

https://auto-trader-rust.vercel.app — `master` 에 push 하면 자동으로 다시 배포됩니다.

- 서버 없이 **브라우저 모드**로 동작: 전략은 이 기기 브라우저에 저장, 백테스트는 브라우저에서 계산 (시세는 Binance 공개 주소에서 키 없이 조회)
- 모의투자·실전 봇은 매매 서버가 필요 — 설정 화면에서 서버 주소를 넣으면 봇 화면이 열림 (전략 목록은 그대로)
- 휴대폰: 주소를 열고 "홈 화면에 추가" 하면 앱처럼 실행 (PWA)
- 로컬에서 같은 결과물 만들기: `npm run build:vercel`

### 매매 서버 배포 (봇)

봇은 창을 닫아도 계속 시세를 봐야 해서 항상 켜진 서버가 필요합니다. 저장소 루트의 `Dockerfile` 로 어디든 띄울 수 있습니다.

- 환경변수: `APP_TOKEN`(16자 이상 필수, `openssl rand -hex 24`), 필요하면 `ALLOWED_ORIGINS`. 나머지는 `packages/server/.env.example` 참고
- 디스크: `/data` 에 볼륨을 붙여야 전략·봇 상태·거래 기록이 재시작 후에도 남음
- 지역: **미국 지역은 Binance 가 막음(HTTP 451)** → 도쿄·싱가포르 등 아시아 지역
- 운영 모드(`NODE_ENV=production`, Dockerfile 기본)는 비밀번호가 없으면 켜지지 않고, Vercel 웹·모바일 앱 주소에서 온 요청만 받음
- 재시작·재배포하면 실행 중이던 봇은 자동으로 다시 시작됨 (과거 봉으로 상태를 다시 맞춘 뒤 이어서 감시)
- 연결: 웹 설정 → 서버 연결에 주소(https://…)와 APP_TOKEN → 봇 화면에서 쓸 전략을 골라 "서버에 올리기"

#### AWS Lightsail 서울에 띄우기

1. Lightsail 콘솔에서 인스턴스 생성: 서울(ap-northeast-2), Linux, **OS Only → Ubuntu 24.04**, 메모리 1GB 권장
2. 네트워킹: **고정 IP** 를 만들어 붙이고, 방화벽에 **HTTPS(443)** 추가 (HTTP 80 은 그대로 둠, 8787 은 열지 않음)
3. 서버에서 설치 (업데이트도 같은 명령 — 비밀번호·데이터는 유지):

```bash
curl -fsSL https://raw.githubusercontent.com/ssg-js/auto-trader/master/deploy/setup.sh | sudo bash
```

- 설정·비밀번호는 서버의 `/opt/auto-trader/deploy/.env` 에만 있음. 모의투자·테스트넷이 기본
- 주소는 도메인 없이 `https://<IP의 점을 -로>.sslip.io`, 인증서는 Caddy 가 자동 발급. 내 도메인을 쓰려면 `.env` 의 `SERVER_DOMAIN` 을 바꾸고 다시 실행
- `master` 에 병합해도 매매 서버는 자동으로 바뀌지 않음 (봇이 갑자기 재시작되지 않게) → 위 명령을 다시 실행

### 모바일 앱 (iOS / Android)

같은 React 코드를 [Capacitor](https://capacitorjs.com) 로 감쌉니다.

```bash
cd packages/web
npx cap add ios        # 최초 1회 (Xcode 필요)
npx cap add android    # 최초 1회 (Android Studio 필요)
npm run cap:ios        # 빌드 → 동기화 → Xcode 열기
```

앱의 **설정** 화면에서 서버 주소와 `APP_TOKEN` 을 입력해 접속합니다. 매매 서버는 24시간 켜져 있어야 하므로 앱은 "리모컨", 서버는 별도 머신(집 PC / VPS)에서 돌리는 구조입니다.

## 실전 매매 안전장치

- `LIVE_TRADING_ENABLED=false` (기본) → 실전 봇 생성·시작·주문 모두 차단
- `BINANCE_TESTNET=true` (기본) → 주문이 testnet.binance.vision 으로 감 (가짜 돈)
- `MAX_ORDER_QUOTE` → 주문 1건 금액 상한
- 실전 봇은 손절 또는 트레일링 스탑 필수 + 확인 문구 입력 필요
- 봇은 생성 시점의 전략 **스냅샷**으로 동작 (실행 중 전략 수정이 실전에 바로 반영되는 사고 방지)
- 전체 중지(킬 스위치), 수동 즉시 청산
- API 키는 서버 `.env` 에만 저장, 클라이언트로 전송하지 않음. Binance 키는 **출금 권한 OFF + IP 제한** 권장
- 외부에 서버를 띄울 땐 `APP_TOKEN` 필수 (+ HTTPS 리버스 프록시)

## 디렉터리

```
packages/
  core/     src/types.ts        전략 스키마 (공유 타입)
            src/indicators.ts   지표 카탈로그 + 계산
            src/evaluator.ts    규칙 평가, 진입/청산 판단, 리스크 청산
            src/backtest.ts     백테스트 엔진
            src/metrics.ts      수익률·MDD·승률·PF·샤프·B&H 비교
            test/run.ts
  server/   src/binance/        REST(시세·서명 주문) / WS 스트림(공유 구독, 자동 재연결)
            src/brokers/        PaperBroker / BinanceBroker
            src/bots/           BotRunner(봇 1개 실행) / BotManager(생성·시작·복구)
            src/store.ts        JSON 파일 저장소 (→ DB 교체 가능)
            src/index.ts        API 라우트
  web/      src/components/RuleBuilder.tsx  블록 빌더
            src/pages/          전략 / 에디터 / 백테스트 / 봇 / 봇 상세 / 설정
```

## 다음 단계 (로드맵)

- [ ] 매매 로직 상세 정리 후 지표/블록 확장 (멀티 타임프레임, 지표 간 산술 `EMA(9) * 1.01`, 분할 매수/매도)
- [ ] 노드 캔버스형 편집기 (React Flow) — 현재 트리 블록 UI 와 같은 JSON 을 공유
- [ ] 파라미터 최적화 / 워크포워드 검증 (과적합 방지)
- [ ] 선물(실전 숏·레버리지) 지원
- [ ] 저장소 SQLite/Postgres 전환, 사용자 계정
- [ ] 알림 (텔레그램 / 푸시), BNB 수수료 환산
