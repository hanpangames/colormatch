# Color Match

세션 시작 시 `DESIGN.md`(기획)를 먼저 읽는다. 기획이 바뀌면 `DESIGN.md`의 결정 사항과 변경 기록을 함께 갱신한다.

- 본 게임: `/` (`index.html`). 개발자 모드: `/devmode/`. 개발자 페이지: `/regiontest/`.
  게임 코드는 `js/game.js` + `css/game.css` 하나를 두 페이지가 같이 쓴다. 개발자 도구는 `COLORMATCH_DEV`일 때만 나온다.
- 본 게임에는 개발자용 버튼을 두지 않는다. 개발자 기능은 `/devmode/`에 `[DEV]`로 표시해서 넣는다.
- 공용 로직: `js/` (색 계산 `color.js`, 사진 `photo.js`, 목표 픽셀 선택 `picker.js`).
- `prototype` 브랜치는 프로토타입 보관용. 작업은 `main`에서 한다.
- 로컬 실행: `powershell -ExecutionPolicy Bypass -File serve.ps1` → http://localhost:8765/
  (이 PC에는 Python/Node가 없어서 PowerShell 정적 서버를 쓴다.)
