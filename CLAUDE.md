# Color Match

세션 시작 시 `DESIGN.md`(기획)를 먼저 읽는다. 기획이 바뀌면 `DESIGN.md`의 결정 사항과 변경 기록을 함께 갱신한다.

- 게임: `index.html`. 테스트 페이지: `regiontest/`. 공용 로직: `js/`.
- 로컬 실행: `powershell -ExecutionPolicy Bypass -File serve.ps1` → http://localhost:8765/
  (이 PC에는 Python/Node가 없어서 PowerShell 정적 서버를 쓴다. index.html을 직접 열어도 된다.)
