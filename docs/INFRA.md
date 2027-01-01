# INFRA — 사용 중인 서버·서비스 (2026-12-10 기준)

> 계정 ID·키 값은 적지 않는다(공개 저장소). 값은 각 서비스 화면에서 확인.

## 한눈에

| 역할 | 서비스 | 무엇이 있나 | 위치 | 요금제·사용량 |
|---|---|---|---|---|
| 웹 화면 + 서버 함수 | **Vercel** (프로젝트 `mir`) | 화면(React), `api/` 함수 15개 | 함수: Node 2개는 미국 동부(iad1), Edge 13개는 요청 가까운 곳 | 요금제 화면에서 확인 필요(개인 Hobby 면 약관상 비상업용) |
| DB·로그인·파일 | **Supabase** (`MIR_SMART`) | Postgres 17(마이그레이션 47개), 로그인, 파일 버킷 `docs`·`models`·`models4d` | 서울(ap-northeast-2) | **Free** — DB 20 MB/500 MB, 파일 308 MB/1 GB, 사용자 7, 프로젝트 4 |
| 3D 데이터 | **Cloudflare R2** (버킷 `mir-models`) | 3D 타일(svf·lite), 속성 색인, 간섭·물량 산출물 | Cloudflare | 약 5.5 GB(무료 10 GB 안, 예산 9.8 GB), 내려받기 요금 없음 |
| 모델 원본·변환·자료 | **Autodesk ACC / APS** | 자료관리 폴더, 모델 변환본(SVF), 남양주왕숙 오토데스크 뷰어, DWG 도면 | Autodesk 클라우드 | 회사 ACC 범위(변환본을 읽기만 — 별도 변환 비용 없음) |
| 코드·자동 작업 | **GitHub** (`Kojongchan/Mir`, 공개) + Actions | 코드, CI(타입체크·빌드), 배포 화면 점검(Smoke), 3D 타일 변환(convert-4d, 1회 최대 약 85분) | GitHub | 공개 저장소라 Actions 무료 |
| AI | **Claude** | 각자 구독 + MIR 연결 도구 21개(`/api/mcp`), 서버 AI 키는 넣지 않음(D32) | Anthropic | 개인 구독 |
| 글꼴 | jsDelivr(Pretendard), rsms.me(Inter) | 화면 글꼴 | 외부 CDN | 무료 |

## 주소
- 운영: `mir-smart.vercel.app` (예비 주소 `mir-kappa…`, `mir-kojongchans-projects…`, `mir-git-main…` 도 같은 운영 배포)
- 미리보기: 브랜치마다 `mir-<해시>-kojongchans-projects.vercel.app` (배포 보호 — 자동 점검은 우회 비밀값 사용)
- 회사 도메인은 Vercel 에 등록만 됨 — 전산실 DNS 등록 뒤에 열린다(주소는 공개 저장소라 적지 않음). CDN 도메인 없음(3D 타일은 R2 서명 주소로 원본에서 직접)

## 흐름
1. ACC 에 모델(NWD·RVT·IFC) 업로드 → ACC 가 변환(SVF)
2. 관리자 「3D 타일 만들기」 → Vercel 함수가 GitHub Actions(convert-4d) 실행 → SVF 읽어 3D 타일 빌드 → R2 저장
3. 화면이 Vercel 함수(`/api/aps-convert`)에서 R2 서명 주소 목록을 받아 타일을 R2 에서 직접 받음(브라우저 Cache Storage 에 보관)
4. 이슈·일보·기성 등 업무 데이터는 Supabase(서울), 자료 파일은 Supabase Storage `docs` 또는 ACC
5. 3D 화면을 연 기기마다 성능 기록 한 줄(`viewer_perf`, 관리자만 읽음) — 내장 그래픽 PC 실측용

## 비밀값(이름만)
- Vercel: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`(화면용 공개 키), `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `APS_CLIENT_ID`, `APS_CLIENT_SECRET`,
  `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `GH_TOKEN`, `GH_REPO`, `GH_REF`
- GitHub Actions: `APS_CLIENT_ID`, `APS_CLIENT_SECRET`, `R2_*`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `MIR_TEST_USERNAME`, `MIR_TEST_PASSWORD`,
  `VERCEL_BYPASS_SECRET` / 변수 `SMOKE_PROJECT_NAME`, `SMOKE_4D_PROJECT`

## 점검할 것 (2026-12-10)
1. **Supabase Free**: 사용이 1주 이상 없으면 일시정지되고, 자동 백업이 없다. 현장 시범 전 Pro(월 25달러) 검토.
2. **Vercel 요금제**: 개인 Hobby 면 약관상 업무용 불가 → Pro(월 20달러/인) 검토.
3. **Vercel 비밀값 형식**: `R2_SECRET_ACCESS_KEY`, `GH_TOKEN` 이 읽기 가능 형식(Vercel 경고 readable-secret) → Sensitive 로 다시 등록.
4. **3D 전송 속도**: R2 원본 직접 → Cloudflare 도메인 연결(CDN 캐시, 서울 거점) 검토(월 0~5달러 + 도메인).
5. **함수 위치**: Node 함수(AI·AI 연결)는 미국 동부 — DB(서울)와 멀다. 프로젝트 기본 함수 지역을 서울(icn1)로 검토.
6. **공개 저장소**: 코드는 누구나 볼 수 있다(비밀값은 없음). 공개 유지로 확정(사용자 2026-10-26). 비공개로 바꾸면(2026-12 확인): **Vercel 이 계정 주인(무료 요금제) 또는 팀원(Pro)이 쓴 커밋만 배포한다 — Claude 이름 커밋은 막힌다**(Pro 로 바꿔도 같음, 커밋을 계정 주인 이름으로 남겨야 풀림) · 저장소 자체는 0원 · 자동 작업은 월 2,000분($12)까지 무료, 넘으면 분당 $0.006(지난 30일 약 2,150분) · 중간 파일은 500 MB 넘으면 GB·월당 $0.25(결제 수단 필요) · **자동 작업 컴퓨터가 4코어 16 GB → 2코어 8 GB** 라 메모리 12 GB 를 쓰는 타일 변환은 안 돌 가능성이 크다. 16 GB 컴퓨터는 Team 이상 조직 요금제에서만(1인 월 $4 + 분당 $0.012). **비공개로 가는 길(사용자 결정 대기, 2026-12-30)**: ① 모델 변환 작업(`convert-4d.yml`·`lab-clusters.yml` 과 쓰는 `scripts/`)만 회사 정보 없는 작은 공개 저장소로 떼고 앱의 `GH_REPO`·`GH_TOKEN`·`GH_REF` 를 그쪽으로(변환은 계속 무료·16 GB) ② 커밋을 계정 주인 이름으로 남겨 Vercel 막힘을 푼다 — `Co-Authored-By` 만으로도 막힌다는 보고가 있어 시험 필요 ③ 본 저장소를 비공개로(남는 자동 작업은 CI·점검 월 약 800분). 떠 있는 사이트는 그대로고, 안 되면 바로 공개로 되돌릴 수 있다.
7. **Vercel 자동 방어**(2027-01-02 확인): 우리 쪽 설정과 상관없이 Vercel 이 의심스러운 접속에 「브라우저 확인」을 요구한다(응답 403, 머리글 `x-vercel-mitigated: challenge`).
   작업 환경의 자동 점검이 여기에 걸렸고(브라우저 1개에서도 간헐적), 같은 시각 GitHub 자동 점검은 29개 모두 통과했다 — 사이트 고장이 아니다. Vercel 설명으로는 사람이 쓰는 브라우저는 확인을 저절로 통과한다(우리가 직접 확인한 것은 아님).
   Vercel 문서는 **여러 사람이 같은 공인 IP 를 쓰는 회사망**도 걸릴 수 있다고 적는다. 지금까지 사용자 보고는 없음. Pro 로 바꾸면 회사 공인 IP 를 예외(System Bypass Rules, Pro 이상)로 등록할 수 있다
   ([문서](https://vercel.com/docs/vercel-firewall/vercel-waf/system-bypass-rules)). 작업 환경에서 운영 사이트를 점검할 때는 브라우저를 한 번에 하나만 띄운다.
