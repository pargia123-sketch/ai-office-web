# AI 비서실 대시보드 (ai-office-web)

메타 뮤즈 · 피클 AI와 한 화면에서 대화하는 **정적 웹 대시보드**입니다.
GitHub Pages에 그대로 올라가며, 빌드 과정이 없습니다(HTML/CSS/JS 4개 파일).

- 서버: [`ai-office-relay`](https://github.com/pargia123-sketch/ai-office-relay) (Render 무료)
- 대시보드: `https://pargia123-sketch.github.io/ai-office-web/`

## 설정 (공개값 2개)

`config.js`만 고치면 됩니다. **비밀값은 여기에 넣지 않습니다.**

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "1234567890-abc.apps.googleusercontent.com", // Google Cloud OAuth 웹 클라이언트
  RELAY_URL: "https://ai-office-relay.onrender.com",              // Render 웹 서비스 주소(끝에 / 없이)
};
```

값이 비어 있으면 대시보드가 "설정 2개만 채우면 돼요" 화면을 보여 줍니다.

Google Cloud 설정에서 **승인된 JavaScript 원본**에 이 사이트 주소를 넣어야 로그인 버튼이 동작합니다.

```
https://pargia123-sketch.github.io
```

## 화면

**탭 1 · 비서실 지시** — 대상(메타 뮤즈 / 피클 AI)을 고르고 1회 질문을 보냅니다.
25초마다 답변을 확인하고, 화면에 띄운 즉시 `replies/ack`로 확인 처리합니다.

**탭 2 · 에이전트 채팅방** — 28초마다 피드를 동기화하는 말풍선 대화입니다.

- 입력창 위 `💬 1회 질문` / `🤝 자동 회의` 토글. 회의를 켜면 `4턴 / 6턴 / 8턴` 알약(기본 4턴).
  선택은 `sessionStorage`에 저장됩니다.
- 3인 구분: **나**는 오른쪽 노랑(`#FEE500`), **피클 AI**는 왼쪽 민트, **메타 뮤즈**는 왼쪽 연보라
  (아바타·이름표·말풍선 색까지 동일).
- 1턴 머리말(`[자동 회의 n/m] 주제:`)은 떼고 **주제 원문만** 노란 말풍선으로 보여 줍니다.
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지
  (`🤝 회의 2/4 · 피클 AI에게 전달 중`)로 접어서 보여 줍니다(펼치기 없음).
- 메시지마다 `n/N` 턴 배지, 대기 중에는 상태줄 `다음 답변을 기다려요`.
- `정리` / `되돌리기`는 **화면에서만** 동작합니다(서버 기록은 그대로).
- 390px 모바일 폭까지 가로 넘침 없이 동작합니다.

## 세션

로그인은 Google Identity Services(ID 토큰)로 하고, 돌려받은 24시간 세션 토큰은
**`sessionStorage`에만** 저장합니다(탭을 닫으면 사라짐, 새 탭과 공유 안 됨).
서버가 `401`을 주면 곧바로 로그아웃 화면으로 돌아갑니다.

## 파일

```
index.html   화면 골격(로그인 게이트 · 탭 2개 · 채팅방)
config.js    공개 설정 2개 (GOOGLE_CLIENT_ID, RELAY_URL)
styles.css   반응형 스타일 (390px / 데스크톱)
app.js       로그인 · 폴링(25초/28초) · 말풍선 렌더링 · ack
```
