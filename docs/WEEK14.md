# 14주차 · 첨부파일 보안 적용 기록 (R14-1~R14-8)

**기준:** 13주차까지 적용된 Secure Board / `w14.secure coding(1).pdf` 8, 25~46, 49~53쪽.

> 이 문서는 실제 코드 위치와 검사 방법을 정리한 제출용 초안입니다. **브라우저 Network 캡처와 실제 실행 결과는 본인 PC에서 확인한 뒤 기록하세요.** 이 ZIP은 본인의 로컬 DB/첨부파일 및 캡처본을 포함하지 않습니다.

## 1. 수정 전 위험과 수정 위치

| 요구사항 | 외부 입력·기존 위험 | 변경 코드 | 방어 동작 | 다시 제거하면? |
|---|---|---|---|---|
| R14-1 | multipart의 파일 바이트 / 크기 제한 없음 | `server/src/routes/files.ts`의 `limits.fileSize`(+1바이트 경계 보정)와 `file.size` 최종 검사; `app.ts` Multer 오류 처리 | 정확히 5MiB 허용, 초과 413 | 큰 파일로 디스크/자원 고갈 |
| R14-2 | `file.originalname` / 모든 형식 허용 | `files.ts`의 `ALLOWED_EXTENSIONS`와 `fileFilter` | jpg/jpeg/png/gif/pdf/txt 외 400 | HTML/JS 등 위험 파일 업로드 |
| R14-3 | 원본 이름이 실제 저장 경로의 일부 | `files.ts`의 `randomUUID()` | 파일마다 고유한 저장 이름 | 이름 충돌·경로 조작·파일명 노출 |
| R14-4 | 성공 시 `res.json({file})`로 절대 경로 포함 가능 | `files.ts` 성공 응답 | `message`, `fileId`만 반환 | 내부 `path`/`destination` 노출 |
| R14-5 | `req.query.name`을 `path.join`에 바로 연결 | `files.ts` 다운로드 조회·검사 | DB에 등록된 이름 확인, 안전한 상대경로/실제 경로(realpath) 검사 | `../` 및 심볼릭 링크를 통한 폴더 밖 접근 |
| R14-6 | GET 다운로드에 인증·게시글 검사 누락 | `files.ts`의 `requireAuth`, `JOIN posts` | 비로그인 401, 없는 파일/게시글 404; 공개 글 첨부는 로그인 사용자 이용 가능 | 인증 없이 다운로드·없는 객체 우회 |
| R14-7 | `res.sendFile`로 브라우저 내 렌더링 가능 | `files.ts`의 `res.download` | `Content-Disposition: attachment` | PDF·이미지 inline 표시 |
| R14-8 | 파일 처리 변경으로 이전 보안 약화 가능 | `server/tests/week14.test.cjs`, `npm run test:week14` | R10~R14 자동 회귀 | 기존 인증·CSRF·SQL 검사가 무너질 수 있음 |

### 원본 취약 코드 (교수 자료 27~28쪽과 Starter에서 확인)

```ts
// 기존: 업로드 확장자/크기 제한 없고 원본 파일명을 저장에 사용
filename: (_req, file, cb) => cb(null, `${Date.now()}_${path.basename(file.originalname)}`)
// 기존: Multer file 객체에 내부 path/destination이 포함됨
res.json({ message: "uploaded", file });
// 기존: 이름을 DB 조회하지 않고 경로로 연결
const target = path.join(uploadDir, String(req.query.name ?? ""));
res.sendFile(target);
```

### 수정 후 핵심 흐름

- **업로드:** `app.use(requireCsrf)` → `requireAuth` → `multer(limits + fileFilter + randomUUID)` → `postId` 형식 검증 → `INSERT ... VALUES (?,...)` → 경로 없는 JSON.
- **다운로드:** `requireAuth` → `name` 형식 확인 → `attachments JOIN posts` DB 등록 확인 → 경로/실제 경로 검증 → `res.download`.
- **게시글 열람 정책:** Starter에는 비공개 게시글이 없습니다(교수 자료 39쪽). 모든 게시글을 공개로 유지하고 *로그인한 사용자*에게만 첨부파일을 다운로드하도록 합니다. 타인 게시글의 첨부를 무조건 403으로 막는 새로운 권한 정책은 만들지 않습니다.
- **기존 첨부파일:** 이전 주차에 저장된 안전한 `timestamp_파일명`도 DB에서 확인된 경우 내려받을 수 있습니다. 기존 파일을 일괄 이름 변경하지 않습니다.

## 2. 테스트 절차 (실제 결과는 직접 기입)

프로젝트 루트에서 서버 설정은 유지합니다. `.env`/DB/`uploads` 파일은 삭제하지 마세요.

```powershell
cd server
npm ci
npm run test:week14
npm run dev
```

다른 터미널:

```powershell
cd client
npm ci
npm run build
npm run dev
```

| 검사 | 정상/공격 입력 | 기대 HTTP 및 확인 사항 | 실제 결과/캡처 |
|---|---|---|---|
| A-1 | 1MB JPG 업로드 | 200, 성공 | **직접 기록** |
| A-1 | 5MiB를 1바이트 초과 | 413, DB/파일 미저장 | **직접 기록** |
| A-2 | HTML 또는 JS 업로드 | 400 | **직접 기록** |
| A-3 | 동일한 이름으로 두 번 업로드 | `stored_name` 서로 다름 | **직접 기록** |
| A-4 | 정상 업로드의 Network Response | `message`, `fileId`만 있고 `path/destination` 없음 | **직접 기록** |
| R11/13 | 비로그인 업로드 / 로그인인데 CSRF 없는 업로드 | 401 / 403 | **직접 기록** |
| B-1 | `?name=../../.env` | 404 (다운로드 차단) | **직접 기록** |
| B-2 | 비로그인 / 없는 이름 / 정상 로그인 | 401 / 404 / 200 | **직접 기록** |
| B-3 | PDF 다운로드 | `Content-Disposition: attachment` | **직접 기록** |
| C | `npm run test:week14` | 10~14주차 테스트 모두 `fail 0` | **직접 기록** |

**고치기 전 증거**는 교수 자료의 취약 코드나 기존 Starter에서 직접 재현한 캡처를 사용하세요. 현재 이미 고친 코드로는 취약 상태를 임의 재연하지 마세요.

## 3. 커밋과 제출

```powershell
# 프로젝트 최상위 폴더에서 실행
 git status --short
 git add -- server/src/routes/files.ts server/src/app.ts server/tests/week14.test.cjs server/package.json client/src/pages/PostForm.tsx README.md docs/WEEK14.md docs/SECURE_CODING_REPORT.md
 git diff --cached --name-only
 git commit -m "fix(files): R14-1~R14-8 secure upload and download"
 git push
```

**절대 커밋하지 않을 것:** `server/.env`, `server/uploads/`, `node_modules`, DB 덤프, 실제 개인정보. `.gitignore` 상태도 확인하세요.

**최종 시한(교수 자료 49쪽): 2026-12-06(일) 23:59 GitHub 업로드.** GitHub 화면에서 마지막 커밋을 직접 확인하세요.

## 4. 개인 Code Defense 대비 (교수 자료 52쪽)

1. **외부 입력 시작:** `POST /api/files/upload`의 `req.body.postId`, Multer의 `file.originalname`, 실제 파일 바이트, `GET /api/files/download?name=...`의 `req.query.name`.
2. **취약점/위험:** 무제한 크기, 위험 확장자, 예측 가능한 저장명, 내부 경로 노출, `../` 디렉터리 이탈, 미인증 다운로드, 브라우저 inline 노출.
3. **방어 코드:** `files.ts`의 `limits`/`fileFilter`/`randomUUID`/DB JOIN/`realpath`/`res.download`, `app.ts`의 Multer 오류 처리 및 CSRF.
4. **코드를 제거하면:** 크기 제한을 제거하면 5MiB 초과 저장 가능; DB 조회·경로 검증 제거 시 임의 파일 읽기; `requireAuth` 제거 시 비로그인 다운로드 가능.
5. **대안:** 저장명 대신 파일 ID 기반 `GET /api/files/:id`, 확장자 외 매직바이트 검증, 다운로드 파일 스트림을 안전하게 제한하여 전달.

**AI 사용 메모:** AI가 14주차 업로드·다운로드 변경 패치와 테스트 초안을 작성했습니다. 원래 API를 ID 기반으로 바꾸지 않고 `?name=`을 유지한 이유는 Starter의 `docs/API.md` 약속과 기존 React 호환성 때문입니다. 실습자는 코드를 읽고 테스트 결과와 남은 오류를 직접 확인합니다.
