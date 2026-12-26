# 새싹 금천 식권 맛집 지도 (웹앱)

새싹 금천캠퍼스(서울 금천구 가산로 70) 도보 반경 1km 제로페이 가맹점 765곳을 함께 쓰는 공유 맛집 지도.
수강생 여러 명이 동시에 확인(비플식권 성공 / 결제 거절), 한줄 메모, 👍, 신규 매장, 주소·지도 링크 수정을 남기면
Neon Postgres에 쌓이고, 모두의 화면에 15초 이내(또는 화면을 다시 켤 때 바로) 반영된다.

- 배포: Vercel 프로젝트 `sesac-meal-map` (https://sesac-meal-map.vercel.app)
- DB: Vercel Marketplace Neon `sesac-meal-map-db` (Singapore sin1) → 프로젝트 환경변수 `DATABASE_URL` 자동 연결
- 위치: 이 폴더는 `r2w8jp5hmn-cyber/sesac-interview-kit` 저장소의 `sesac-meal-map/` 하위 폴더로, Vercel 프로젝트의 Root Directory 로 지정되어 있다.

## 구조

> **v15.1 (2026-12-26, main)** — ① **점심 13:00 이후 오픈 가게 자동 숨김**: `isAfterLunchStart(hours)`가 영업시간 문자열(DB `merchants.hours` 우선 → 없으면 `real_info_25.json`)에서 가장 이른 **시작(오픈) 시각 ≥ 13:00**이면 `true`(브레이크타임·라스트오더·마감 시각은 시작으로 보지 않음, `24시간`/빈 값/파싱 불가는 `false`). 해당 가게는 **기본 지도 핀·목록·랜덤 후보·상태 카운트에서 제외**하고, 검색창(`#q`)에 검색어를 입력했을 때만 보이며(목록 `13시 이후 오픈` 회색 알약, 상세 `점심 불가 · 13시 이후 오픈` 필) 영업시간을 고칠 수 있다. ② **모든 상태 되돌리기**: 상세 시트 상태 줄 바로 아래 **`되돌리기` 버튼**(문 닫음은 검정 `영업 중으로 되돌리기`, 그 외 `비플식권`/`결제거절`은 `직전 상태로 되돌리기` + `지금 → 이전` 표시)이 현재 상태가 기본 상태(`base_status`)와 다를 때 항상 보이고, 1탭으로 직전 유효 상태로 복구(`POST /api/verify {action:'revert'}`). 상태 버튼을 누르면 토스트 `비플식권으로 표시했어요 · 되돌리기`(6500ms, 탭으로 방금 기록 취소), 이미 그 상태인 버튼을 다시 누르면 중복 기록 없이 `이미 ○○ 상태예요 · 되돌리기` 안내. ③ **선택 말풍선·랜덤 결과 거리 표시**: 검정 선택 말풍선(랜덤·핀 탭·목록 탭 공통)에 `[이모지 짧은이름 ★5.0  57m · 도보 1분]` 1줄(거리는 연한 회색 `#9CA3AF` 10.5px), 랜덤 토스트는 `🎲 짧은이름 · 57m · 도보 1분`. 미선택 핀 라벨은 기존 A안(이름만) 유지.
>
> **v15 (2026-12-26, main)** — `찜` + `가본 곳` + 동기 이름 선택(이어보기). 로그인·비밀번호 없이 헤더 검색창 오른쪽 **`내 이름`** 버튼 → 동기 이름 선택 시트(가나다순 39명 · 검색 · `선택 안 함(해제)`)에서 이름을 고르면 `localStorage`(`smm_me_name`)에 기억되고, 그 이름의 찜·별점·후기·가본 곳을 서버(`GET /api/me?name=`)에서 불러와 다른 기기에서 같은 이름을 골라도 이어진다. **이름 없이도 별점·후기는 그대로 저장**(익명, 이 기기에서만 가본 곳)되고, 나중에 이름을 고르면 이 기기에 이름 없이 남긴 별점·후기 수를 알려 주고 토스트·시트 배너 한 번으로 그 이름에 연결한다(`POST /api/me {action:'link'}`). 상세 시트 매장명 오른쪽 **`♥ 찜`** 토글(이름 미선택이면 이름 시트를 먼저 띄우고 고르면 바로 찜). **별점이나 한 줄 후기를 남기면 자동으로 `가본 곳`** (시트 `✓ 가본 곳` 배지, 목록 행 `♥`/`✓`, 상단 필터 줄 맨 앞 `♥ 찜 N`·`✓ 가본 곳 N` 칩 — 하나만 켜지며 지도 핀·목록을 함께 필터링, 캡션 `찜 · N곳`). 서버: `favorites(person_name, merchant_id)` 테이블 신설, `ratings`·`reviews`에 `person_name` 컬럼 가산(`ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, 기존 행은 `''`), `/api/load`에 `roster`(39명) 추가, `POST /api/rating`·`/api/review`가 `name`(명단 이름)을 받으면 `nickname`·`person_name`에 기록, `DELETE /api/review`는 기존처럼 그 기기(`user_key`)가 남긴 글만 삭제. 명단은 좌석표 39명 기준(마니또 앱은 이름+PIN 로그인 뒤에만 명단이 보여 공개 목록을 확인하지 못함 — 좌석표에 없는 캡처 작성자 `이종혁`은 제외).
>
> **v14 (2026-12-26, main)** — 지도 마커를 네이티브 `circle`/`symbol` 레이어에서 **HTML 오버레이(`.pin-layer`)**로 교체했다. **A안**: 흰 원형 이모지 핀(32px, 테두리 2.5px=식권 상태색 `#16a34a`/`#2563eb`/`#9ca3af`/`#dc2626`, 아래 꼬리, 카테고리 이모지 `🍚🍜🍣🍝🍢🍗🍺☕`) + 박스 없는 헤일로 맨글씨(12px Bold, 흰 외곽 2px, 핀 바로 아래 중앙; 그 자리가 막히면 아래 좌우→위→좌/우로 비켜 배치하고 그래도 안 되면 숨김 — 우선순위 별점 > 상태 g/b/c > 거리, 핀은 유지) + 선택된 가게(핀 탭·목록 탭·랜덤 뽑기 동일)는 고대비 검정 알약 말풍선 `[이모지 짧은가게명 · ★5.0]` + 꼬리 + 앵커 점 + `[🏫 새싹 금천 | 출발]` 검정 배지·꼬리·위치 점·점선 반경 링. 지도 라벨용 `shortName(name, cat)`은 괄호 지점명·지점 접미사(서울가산점·독산점·독산직영점… )·수식어(불맛전문 등)·카테고리 글자(자작나무 카페→자작나무)를 줄인 표시 전용으로, DB 원본 `merchants.name`은 건드리지 않는다. 별점 있는 가게는 이름 옆 `★5.0`(앰버 `#B45309`). 지도 바닥은 Cool Gray 그대로. 핀 박스는 `window.__mealPinInfo`로 확인 가능.
 **v14.1 (2026-12-26)**: iOS 핀치줌·화면 확대 버그 수정 — 핀 오버레이(`.pin-layer`)를 `#map` 바로 밑이 아니라 MapLibre 캔버스 컨테이너(`map.getCanvasContainer()`) 안에 붙여 핀·라벨·말풍선 위에서 시작한 터치도 지도 핀치줌·드래그로 처리되고(MapLibre 핸들러는 캔버스 컨테이너에 포함된 터치만 지도 제스처로 센다), 오버레이 전 요소 `touch-action:none`, `html,body` `touch-action:pan-x pan-y` + `gesturestart/gesturechange` preventDefault + viewport `maximum-scale=1, user-scalable=no`로 페이지 자체 확대를 막고, 검색·후기·영업시간 입력을 `font-size:16px`로 올려 iOS 포커스 자동 확대를 없앴다. 핀치 직후 400ms 동안은 합성 click을 무시한다.
>
> **v2 실데이터 프리뷰 (`feat/map-v2-preview` 브랜치)** — 이 브랜치의 `public/index.html`은 지도 v2 UI(2줄 106px 헤더, Apple 팔레트 벡터 지도, halo 라벨 핀, 우하단 원형 버튼 스택 `🎲`·내 위치, 간결 시트)를 실 `/api/load`에 연결한 판이다. `public/assets/`(MapLibre GL JS 4.7.1, `ofm_style_roads.json`, `real_info_25.json`, `app.js`)를 함께 배포한다. 기본 반경 500m(300m 토글), 판정 버튼 중 `됨`/`안 됨`만 `POST /api/verify`(g/r)로 저장(+되돌리기)한다. **v11**: 지도 라벨(`stores-labels`) 둘째 줄에 별점 있는 매장만 카테고리 옆으로 `한식 · ★ 5.0`(별표+숫자는 차분한 딥 앰버 `#A16207`, 카테고리·구분점은 기존 회색)을 표시 — GeoJSON 피처 속성 `ratingAvg`·`ratingCount`·`ratingText`·`ratingSep`을 `/api/load` `dyn.rt`에서 계산해 `format` 표현식으로 넣고, 별점 없는 매장은 기존 두 줄(매장명/카테고리) 그대로다. `symbol-sort-key`는 같은 상태 안에서 별점 있는 매장을 먼저 배치(등급*100 + 별점 없으면 50 + 거리(m)*0.08, 등급 경계 100 유지)해 줌아웃에서도 별점 매장이 우선 노출된다. **v10**: 대표 메뉴를 한 줄 2열 그리드로, 지도 매장명을 줌 비례(`text-size` `interpolate` z14.2 11.5 → z16 13 → z17 14.5 → z18 16px, 카테고리 보조 0.86배·점·halo·offset 비례), 상세 히어로 배경에 카테고리·별점 오버레이와 매장명 아래 한 줄 메타(상태 · `약 57m(1분)` · 컴팩트 영업시간 · `길찾기 ↗`, 경고 배지는 그 아래 작게, `2026.12 확인`은 하단 푸터)로 압축. **v9**: 캠퍼스에서 가까운 25곳의 실제 대표 메뉴·가격·영업시간을 정적 조회 맵 `public/assets/real_info_25.json`(실 DB `merchant_id` 키, `main`·Neon 무변경)으로 시트에 표시 — 메뉴 24/25곳·영업시간 21/25곳 확인, 미확인은 `미등록`/`확인 전`, 브레이크·휴무·라스트오더·점심 주의 배지(예: 돌초밥 16:00 오픈·점심 없음, 연화루 월·화 휴무, 순땡이네 상호 오기·16:00 마감, 장수삼계탕 이전 안내)와 `2026.12 확인` 표기, 지도 `minZoom` 14.2(500m 반경 한눈에). **v8**: 시트에 **별점(1~5) + 한 줄 후기** 추가 — 닉네임 입력 없이 바로 저장(익명 `'익명'`, 기기키 `smm_anon_id` → `X-User`), 내 별점·내 후기(`smm_my_ratings`·`smm_my_review_ids`)는 같은 기기에서 유지, 내 후기만 `삭제` 가능. 목록 정렬은 `거리순`/`별점순`(별점 있는 매장 먼저 → 평균 높은 순 → 후기 많은 순 → 별점 인원 많은 순 → 가까운 순). `main`은 이 브랜치를 합치기 전까지 이전 단일 파일 앱 그대로다.

- `public/index.html` — 프론트엔드 한 파일 (HTML/CSS/JS). `localStorage`에 닉네임(`sesac_meal_nick`)·기기 고유키(`sesac_meal_uid`)·찜(`sesac_meal_favs`)·가봤어요(`sesac_meal_visited`) 보관. (v2 프리뷰 브랜치에서는 `public/assets/app.js`로 분리 — v2는 `smm_anon_id`·`smm_my_ratings`·`smm_my_review_ids` 추가 사용)
- `public/images/categories/*.jpg` — 랜덤 뽑기 결과 카드용 카테고리 대표 음식 이미지 7장(720×405, 한식/중식/일식/양식/분식·간편식/치킨·피자 + 기본 fallback). 실제 매장 음식 사진이 아니며 화면에 `대표 이미지` 배지와 안내 문구를 함께 표시한다.
- `api/*.js` — Vercel Node 서버리스 함수 (총 12개, Hobby 플랜 한도 12개 꽉 참 — 새 함수를 늘리지 않는다)
  - `GET  /api/load[?v=<버전>]` — 전체 스냅샷. 버전이 그대로면 `{v, same:true}`만 (폴링 트래픽 절약). `dyn`에 가산 키 `rt`=`[평균, 인원]`·`rc`=후기 수, `rv` 4번째 값으로 리뷰 id 포함(기존 앱은 무시). **v13**: `hr`=사용자가 수정한 영업시간(`merchants.hours`), `hb`=수정한 사람, `ha`=수정 시각(ISO) — 없으면 앱은 기존 정적 `real_info_25.json` 영업시간을 쓴다. 상태는 `g/b/y/r`에 `c`(문 닫음 제보·최신 기록 우선)가 더해졌다
  - `GET  /api/me[?name=김지수]` — (v15) `?name=`이 있으면 그 이름의 프로필 `{favorites, ratings, review_ids, visited, thumbs}`(찜·가본 곳·내 별점·내 후기 id — 다른 기기에서도 이어보기). 없으면 기존처럼 내가 👍 누른 매장 (`X-User` 헤더)
  - `POST /api/me` — (v15) `{action:'favorite', name, merchant_id, on}` 찜 켜기/끄기 → `{favorites}` · `{action:'link', name}` 이 기기가 이름 없이 남긴 별점·후기를 그 이름에 연결 → `{linked, profile, load}`. 이름은 명단(ROSTER)에 있는 이름만 허용
  - `POST /api/verify` · `POST /api/verify/undo` · `POST /api/verify/delete` — `status`는 `g`(비플식권 성공)·`r`(결제 거절)·`c`(문 닫음). `c`도 `logs`에 기록되고 최신 기록이 현재 상태가 된다(되돌리기·삭제 동일). **(v15.1)** `{merchant_id, nickname, action:'revert'}` = 직전 유효 상태로 되돌리기: 맨 위 기록이 이 기기(`user_key`)의 것이면 현재 상태와 같은 내 기록을 연속으로 지워 그 전 상태(없으면 `base_status`)로 복원(`mode:'undo'`), 아니면 현재와 다른 최근 기록(없으면 `base_status`)을 `note='되돌리기'` 기록으로 추가(`mode:'restore'`, 남의 기록은 지우지 않음) → `{ok, reverted, mode, from, status, load}`
  - `POST /api/rating` — 1~5 별점 upsert (`merchant_id, score, nickname?, name?` → `{ok, score, avg, count, load}`). 기기 키는 `X-User`(v2의 `smm_anon_id`) 또는 본문 `client_id`, 없으면 `n:익명`. (v15) `name`을 보내면 `person_name`에 기록(나중에 익명으로 다시 눌러도 기존 `person_name` 유지)
  - `POST /api/review` · `DELETE /api/review` — 후기 추가(닉네임 없으면 `'익명'`, `{ok, review_id, load}`) / 본인 후기 삭제(`{review_id}` → `user_key` 일치할 때만, 아니면 403·없으면 404). 같은 파일에서 처리해 함수 수 유지. (v15) `name`을 보내면 `nickname`·`person_name`에 그 이름을 기록
  - `POST /api/thumb` (v2 UI에서는 안 씀)
  - `POST /api/merchants` · `POST /api/merchant/edit` — `edit`는 `address`·`custom_map_url`에 더해 `hours`(영업시간, 최대 60자)를 받는다. 빈 문자열이면 사용자 수정값(`hours`/`hours_by`/`hours_at`)을 비워 기본 정보로 되돌린다. v13에서 `merchants`에 `hours`·`hours_by`·`hours_at` 컬럼을 `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`로 가산(기존 데이터 무변경)
  - `POST /api/event` — 행동 로그 1건(또는 최대 20건 배열)을 `events` 테이블에 저장. `event_name` 화이트리스트 + 길이 제한
  - `GET  /api/stats?key=<STATS_KEY>` — 관리자 전용 통계 리포트 (기본 HTML, `?format=json` 이면 JSON). 키는 `STATS_KEY` 환경변수(미설정 시 기본값)로만 확인하고 프론트엔드에는 넣지 않는다
- `lib/db.js` — Neon Postgres 스키마·시드·스냅샷 빌드. 쓰기는 트랜잭션 + `meta.version` 증가.
  - `ratings` 테이블 (v8 가산 전용) — `(merchant_id, user_key)` 기본키, `score SMALLINT CHECK (1..5)`, `nickname`, `created_at`, `updated_at`. `CREATE TABLE IF NOT EXISTS`라 기존 테이블·`main`에 영향 없음. (v15) `person_name TEXT NOT NULL DEFAULT ''` 가산
  - `favorites` 테이블 (v15 가산 전용) — `(person_name, merchant_id)` 기본키, `created_at`. 이름별 찜 목록. `reviews`에도 `person_name` 컬럼 가산
  - `events` 테이블 — `page_view`, `filter_change`, `search`, `random_open`, `random_reroll`, `merchant_open`, `map_click`, `fav_toggle`, `visited_toggle`, `top5_open` 을 익명 기기키(`user_key`)·세션키(`session_id`)와 함께 기록 (앱 데이터 변경이 아니므로 `meta.version` 은 올리지 않음)
  - `/api/stats` 집계 — KST 시간대별 분포·점심 피크(11~13시) 비중, 기능별 사용량, 랜덤→지도 클릭 전환율, 평균 다시 뽑기 횟수, 765곳 검증 현황, 최근 30일 DAU/이벤트 추이, 좋아요/지도 클릭 TOP 10
- `lib/seed.json` — 초기 765곳 (Pickle 미니앱 `seed.py`에서 추출)

## 동시성

- 모든 쓰기는 Postgres 트랜잭션 안에서 처리되고, 같은 트랜잭션에서 `meta.version`을 1 올린다.
- 확인 기록은 append-only(`logs`), 👍는 `(merchant_id, user_key)` 기본키, 신규 매장은 advisory lock으로 id를 직렬 발급.
- 클라이언트는 `GET /api/load?v=<내가 가진 버전>`을 15초마다 호출하고, 버전이 다를 때만 전체를 받아 반영한다.
- 신규 매장·주소 수정 시 거리·좌표는 Photon(komoot) → Nominatim(OSM) 순서로 지오코딩한다(실패해도 저장은 됨).
