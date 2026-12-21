# 새싹 금천 식권 맛집 지도 (웹앱)

새싹 금천캠퍼스(서울 금천구 가산로 70) 도보 반경 1km 제로페이 가맹점 765곳을 함께 쓰는 공유 맛집 지도.
수강생 여러 명이 동시에 확인(비플식권 성공 / 결제 거절), 한줄 메모, 👍, 신규 매장, 주소·지도 링크 수정을 남기면
Neon Postgres에 쌓이고, 모두의 화면에 15초 이내(또는 화면을 다시 켤 때 바로) 반영된다.

- 배포: Vercel 프로젝트 `sesac-meal-map` (https://sesac-meal-map.vercel.app)
- DB: Vercel Marketplace Neon `sesac-meal-map-db` (Singapore sin1) → 프로젝트 환경변수 `DATABASE_URL` 자동 연결
- 위치: 이 폴더는 `r2w8jp5hmn-cyber/sesac-interview-kit` 저장소의 `sesac-meal-map/` 하위 폴더로, Vercel 프로젝트의 Root Directory 로 지정되어 있다.

## 구조

- `public/index.html` — 프론트엔드 한 파일 (HTML/CSS/JS). `localStorage`에 닉네임(`sesac_meal_nick`)·기기 고유키(`sesac_meal_uid`)·찜(`sesac_meal_favs`)·가봤어요(`sesac_meal_visited`) 보관.
- `api/*.js` — Vercel Node 서버리스 함수
  - `GET  /api/load[?v=<버전>]` — 전체 스냅샷. 버전이 그대로면 `{v, same:true}`만 (폴링 트래픽 절약)
  - `GET  /api/me` — 내가 👍 누른 매장 (`X-User` 헤더)
  - `POST /api/verify` · `POST /api/verify/undo` · `POST /api/verify/delete`
  - `POST /api/review` · `POST /api/thumb`
  - `POST /api/merchants` · `POST /api/merchant/edit`
- `lib/db.js` — Neon Postgres 스키마·시드·스냅샷 빌드. 쓰기는 트랜잭션 + `meta.version` 증가.
- `lib/seed.json` — 초기 765곳 (Pickle 미니앱 `seed.py`에서 추출)

## 동시성

- 모든 쓰기는 Postgres 트랜잭션 안에서 처리되고, 같은 트랜잭션에서 `meta.version`을 1 올린다.
- 확인 기록은 append-only(`logs`), 👍는 `(merchant_id, user_key)` 기본키, 신규 매장은 advisory lock으로 id를 직렬 발급.
- 클라이언트는 `GET /api/load?v=<내가 가진 버전>`을 15초마다 호출하고, 버전이 다를 때만 전체를 받아 반영한다.
- 신규 매장·주소 수정 시 거리·좌표는 Photon(komoot) → Nominatim(OSM) 순서로 지오코딩한다(실패해도 저장은 됨).
