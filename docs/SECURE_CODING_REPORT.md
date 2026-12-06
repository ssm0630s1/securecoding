# Secure Coding Report — 최종 프로젝트 보고서 초안

**프로젝트:** React + Express + MySQL 기반 Secure Board

**범위:** 10~14주차 취약점 개선 / 15주차 Code Defense 준비

> **제출 전 필수:** 자동 테스트 출력, 브라우저 Network 정상·공격 요청 캡처, 자신의 이름·학번 등은 본인이 추가하세요. 여기 있는 결과는 테스트 명령이나 기대값으로 제시한 것이며, 사용자의 실제 PC에서 실행했다고 주장하지 않습니다.

## 프로젝트 개요

- 처음부터 취약점이 포함된 수업용 게시판을 보안 요구사항 R10-1~R14-8에 따라 개선.
- 프론트엔드: React + TypeScript, 백엔드: Express + TypeScript, DB: MySQL 8.
- 계정(비밀번호/역할), 게시글·댓글, 파일 업로드/다운로드, 관리자 API를 보안 대상으로 선정.
- `docs/API.md`에 지정된 API 경로와 요청 필드 이름을 유지.

## 주차별 개선 요약

| 주차 | 보안 문제 | 적용 방식 | 확인 방법 |
|---|---|---|---|
| 10 | SQL Injection, 잘못된 입력, XSS | SQL 파라미터 바인딩, ID·문자열·길이 검증, 본문 DOMPurify 허용 태그 제한 | `tests/week10.test.cjs`, 브라우저 XSS 확인 |
| 11 | 약한 비밀번호 저장, 계정 정보 노출, 무차별 대입 | bcrypt, 최소 8자, 로그인 실패 메시지 통일, 5회 실패 계정 잠금, 인증 검사 | `tests/week11.test.cjs` |
| 12 | 타인 글·댓글 조작, 관리자 권한 위조, 비밀번호 해시 응답 | 세션 사용자 기준 소유권 확인, 관리자 전용 API 인가, 안전한 회원 목록 | `tests/week12.test.cjs` |
| 13 | 세션 고정, 로그아웃 뒤 재사용, CSRF, 내부정보 노출 | 로그인 시 세션 재발급, 서버 세션 파기, 쿠키 옵션, CSRF 토큰, 일반화된 오류·로그, 환경변수 | `tests/week13.test.cjs` |
| 14 | 파일 크기/확장자·파일명·경로·다운로드 접근 문제 | 5MiB 제한, 확장자 Allowlist, UUID 파일명, 경로 비노출, DB 기반 조회·경로 검사·로그인·attachment 헤더 | `tests/week14.test.cjs` |

## 14주차 상세 분석

### 업로드: 외부 입력 → 위험 → 수정

1. **외부 입력:** `req.body.postId`, `file.originalname`, `file.mimetype`, 업로드 바이트. 입력이 브라우저에서 왔기 때문에 서버가 검증해야 함.
2. **기존 위험:** 저장 이름이 `${Date.now()}_${path.basename(originalname)}`이었고, 크기/확장자 제한이 없었음. `res.json({ file })`는 Multer의 `path`/`destination`까지 노출할 수 있음.
3. **적용:** `server/src/routes/files.ts`의 `limits.fileSize`(경계 +1 보정)와 업로드 완료 후 `file.size > 5MiB` 검사, `fileFilter`, `randomUUID`; `server/src/app.ts`에서 `LIMIT_FILE_SIZE=413`, `INVALID_TYPE=400` 처리.
4. **SQLi 방어:** `INSERT ... VALUES (?, ?, ?, ?, ?, ?)` 바인딩 유지. DB 저장 실패 파일 정리.
5. **테스트:** 5MiB 정확히 허용, 초과 413, `.html/.js` 400, 같은 이름 재업로드 저장명이 서로 다름, 경로 없는 JSON 확인.

### 다운로드: 외부 입력 → 위험 → 수정

1. **외부 입력:** `req.query.name`.
2. **기존 위험:** `path.join(uploadDir, name)`으로 임의의 경로를 만드는 Path Traversal; 인증·DB 연관성 검사 없이 `sendFile` 수행.
3. **적용:** `requireAuth`에서 로그인 확인. `attachments JOIN posts`로 존재하는 첨부·공개 게시글에 연결됐는지 검사. 경로 상대값 및 `realpath`로 uploads 폴더 밖 접근 방지, `res.download`로 강제 다운로드.
4. **정책:** 비공개 글이 없는 Starter이므로 게시글은 모두 공개. 로그인한 일반 사용자는 타인 공개 게시글의 첨부파일도 받을 수 있음.
5. **테스트:** 비로그인 401, 없는 이름·`../` 404, 정상 파일 200, `Content-Disposition: attachment`, 심볼릭 링크 이탈 404.

## 검증 증거 기록 (실습자가 채울 항목)

- 10~13주차 이전 테스트 화면 및 `node --test` 출력: **첨부 필요**
- 14주차 `npm run test:week14` 실제 출력 (`tests`, `pass`, `fail`): **첨부 필요**
- Network 1MB 정상 JPG 및 5MiB 초과 파일 요청 응답: **첨부 필요**
- 확장자 거부, 비로그인/CSRF 오류, 폴더 탈출 다운로드 차단: **첨부 필요**
- 정상 PDF 다운로드 응답 `Content-Disposition: attachment`: **첨부 필요**
- GitHub 저장소 최신 커밋·푸시 확인 화면: **첨부 필요**

## Code Defense 예상 질문과 답

1. **입력 시작 위치?** `req.body.postId`, `req.file`, `req.query.name` 등. 브라우저 제공 이름과 MIME은 신뢰하지 않음.
2. **수정 전 위험?** 크기 무제한·위험 파일 저장·경로 조작·로그인 없는 다운로드 등.
3. **방어 코드 위치?** `server/src/routes/files.ts`, `server/src/app.ts`, `server/src/security/csrf.ts`.
4. **한 줄 제거 시?** `requireAuth` 삭제 시 익명 다운로드, `fileFilter` 제거 시 JS/HTML 업로드, 경로 검사 제거 시 업로드 폴더 밖 파일 노출 위험.
5. **다른 방법?** 파일 ID 다운로드 라우트, 파일 시그니처·바이러스 검사, 오브젝트 스토리지의 권한부여 URL.

## AI 사용 메모

AI를 이용해 요구사항을 코드 위치로 나누고 업로드·다운로드 보안 수정 및 테스트 코드를 생성함. 실제 수업 프로젝트의 공개 게시글 정책과 `docs/API.md`를 확인해 다운로드를 관리자/작성자만 가능하도록 과도하게 제한하는 제안은 적용하지 않음. 로컬 브라우저 테스트·실행 결과는 학생이 직접 확인하고 설명해야 함.

## 제출 기준

- 교수 자료: **2026-12-06(일) 23:59까지 GitHub 최종본 업로드**.
- `README.md`, Secure Coding Report, 전체 코드와 실행 상태 정리.
- 발표 10분 권장 + 질문 약 5분. 개인 Code Defense 질문 5개를 설명할 수 있도록 준비.
