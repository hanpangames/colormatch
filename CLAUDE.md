# Color Match

세션 시작 시 `DESIGN.md`(기획)를 먼저 읽는다. 기획이 바뀌면 `DESIGN.md`의 결정 사항과 변경 기록을 함께 갱신한다.

- `main` = 배포 버전. 본 게임 `/`(`index.html`) 하나만 있다. 개발자용 버튼·페이지를 두지 않는다.
- `prototype` 브랜치 = 프로토타입 보관용. 개발자 모드 `/devmode/`와 개발자 페이지 `/regiontest/`는 여기에만 있다.
  실험이나 개발자 도구가 필요하면 `prototype`에서 하고, 결정된 것만 `main`에 옮긴다.
- 코드: `js/game.js`(화면·라운드·채점·돋보기) + `css/game.css`, 공용 로직 `js/color.js`(색 계산), `js/photo.js`(사진),
  `js/picker.js`(목표 픽셀 선택).
- 정적 사이트다(빌드 없음, 모든 경로는 상대 경로). GitHub Pages 등에 저장소 루트를 그대로 올리면 된다(`.nojekyll` 포함).
- 로컬 실행: `powershell -ExecutionPolicy Bypass -File serve.ps1` → http://localhost:8765/
  (이 PC에는 Python/Node가 없어서 PowerShell 정적 서버를 쓴다.)
