/* AI 비서실 대시보드
   - 세션 토큰은 sessionStorage에만 저장 (탭을 닫으면 사라짐)
   - 비밀값은 이 파일에 없습니다. 서버(Render)가 키를 보관합니다. */

(function () {
  "use strict";

  var config = window.AI_OFFICE_CONFIG || {};
  var RELAY_URL = String(config.RELAY_URL || "").trim().replace(/\/+$/, "");
  var CLIENT_ID = String(config.GOOGLE_CLIENT_ID || "").trim();

  var STORE_KEYS = {
    session: "aiOffice.session",
    tab: "aiOffice.tab",
    mode: "aiOffice.room.mode",
    turns: "aiOffice.room.turns",
    tidy: "aiOffice.room.tidyBefore",
  };

  var POLL_MS = { office: 25000, room: 28000 };
  var MEETING_TURNS = [4, 6, 8];

  var state = {
    session: null,
    tab: "office",
    target: "muse",
    mode: "single",
    turns: 4,
    items: [],
    answeredIds: [],
    tidyBefore: 0,
    pollTimer: null,
    sending: false,
    feedSignature: "",
  };

  /* ─────────────────────────────── 저장소 도우미 ─────────────────────────────── */
  function readStore(key) {
    try {
      return window.sessionStorage.getItem(key);
    } catch (error) {
      return null;
    }
  }
  function writeStore(key, value) {
    try {
      window.sessionStorage.setItem(key, value);
    } catch (error) {
      /* 저장할 수 없는 환경이면 그냥 넘어간다 */
    }
  }
  function removeStore(key) {
    try {
      window.sessionStorage.removeItem(key);
    } catch (error) {
      /* 무시 */
    }
  }

  function saveSession(data) {
    var session = {
      token: data.session_token,
      email: data.email,
      exp: Date.now() + Number(data.expires_in || 86400) * 1000,
    };
    state.session = session;
    writeStore(STORE_KEYS.session, JSON.stringify(session));
    return session;
  }

  function loadSession() {
    var raw = readStore(STORE_KEYS.session);
    if (!raw) return null;
    try {
      var session = JSON.parse(raw);
      if (!session || !session.token || !session.exp) return null;
      if (Number(session.exp) <= Date.now()) return null;
      return session;
    } catch (error) {
      return null;
    }
  }

  function clearSession() {
    state.session = null;
    removeStore(STORE_KEYS.session);
  }

  /* ─────────────────────────────── 화면 도우미 ─────────────────────────────── */
  function $(id) {
    return document.getElementById(id);
  }
  function show(id) {
    var element = $(id);
    if (element) element.hidden = false;
  }
  function hide(id) {
    var element = $(id);
    if (element) element.hidden = true;
  }
  function setText(id, text) {
    var element = $(id);
    if (element) element.textContent = text || "";
  }

  var toastTimer = null;
  function toast(message) {
    var element = $("toast");
    if (!element) return;
    element.textContent = message;
    element.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      element.hidden = true;
    }, 3200);
  }

  function escapeHtml(text) {
    return String(text == null ? "" : text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  /** 줄바꿈·인용(> )을 살려 안전한 HTML로 바꾼다. */
  function formatText(text) {
    var lines = String(text == null ? "" : text).replace(/\r\n/g, "\n").split("\n");
    var html = [];
    var quote = [];

    function flushQuote() {
      if (!quote.length) return;
      html.push('<div class="quote">' + quote.map(escapeHtml).join("<br>") + "</div>");
      quote = [];
    }

    for (var i = 0; i < lines.length; i += 1) {
      var line = lines[i];
      if (line.indexOf("> ") === 0) {
        quote.push(line.slice(2));
        continue;
      }
      if (line.trim() === ">") {
        quote.push("");
        continue;
      }
      flushQuote();
      if (line.trim() === "") {
        html.push('<div class="gap"></div>');
        continue;
      }
      html.push('<div class="line">' + escapeHtml(line) + "</div>");
    }
    flushQuote();
    return html.join("");
  }

  function parseTime(value) {
    var stamp = Date.parse(value || "");
    return Number.isFinite(stamp) ? stamp : 0;
  }

  function clock(value) {
    var stamp = parseTime(value);
    if (!stamp) return "";
    var date = new Date(stamp);
    var hours = String(date.getHours()).padStart(2, "0");
    var minutes = String(date.getMinutes()).padStart(2, "0");
    return hours + ":" + minutes;
  }

  function personaOf(source) {
    if (source === "pickle") {
      return { key: "pickle", label: "피클 AI", avatar: "🥒", className: "pickle" };
    }
    return { key: "muse", label: "메타 뮤즈", avatar: "🌙", className: "muse" };
  }

  /** `[자동 회의 n/m] ` 머리말을 떼고 주제 원문만 남긴다. */
  function stripMeetingHeader(text) {
    return String(text || "")
      .replace(/^\s*\[자동 회의\s*\d+\s*\/\s*\d+\]\s*/, "")
      .trim();
  }

  function topicOf(item) {
    var topic = String(item.topic || "").trim();
    if (topic) return topic;
    return stripMeetingHeader(item.message).split("\n")[0].trim();
  }

  /* ─────────────────────────────── API ─────────────────────────────── */
  function api(path, options) {
    options = options || {};
    if (!RELAY_URL) {
      return Promise.reject(new Error("RELAY_URL이 설정되지 않았습니다."));
    }
    if (state.session && Number(state.session.exp) <= Date.now()) {
      logout("로그인이 만료됐어요. 다시 로그인해 주세요.");
      return Promise.reject(new Error("unauthorized"));
    }

    var headers = { Accept: "application/json" };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    if (options.auth !== false) {
      if (!state.session) {
        logout("다시 로그인해 주세요.");
        return Promise.reject(new Error("unauthorized"));
      }
      headers.Authorization = "Bearer " + state.session.token;
    }

    return fetch(RELAY_URL + path, {
      method: options.method || "GET",
      headers: headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    })
      .catch(function () {
        throw new Error("서버에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.");
      })
      .then(function (response) {
        if (response.status === 401 && options.auth !== false) {
          logout("로그인이 만료됐어요. 다시 로그인해 주세요.");
          throw new Error("unauthorized");
        }
        if (response.status === 429) {
          var retry = Number(response.headers.get("Retry-After") || 60);
          throw new Error("요청이 너무 잦아요. " + retry + "초 뒤에 다시 시도해 주세요.");
        }
        return response
          .json()
          .catch(function () {
            return {};
          })
          .then(function (data) {
            if (!response.ok) {
              var detail = data && data.detail;
              if (Array.isArray(detail)) detail = detail.map(function (d) { return d.msg; }).join(", ");
              throw new Error(detail || "요청을 처리하지 못했어요 (" + response.status + ")");
            }
            return data;
          });
      });
  }

  /* ─────────────────────────────── 로그인 ─────────────────────────────── */
  function showSetup() {
    hide("login-screen");
    hide("dashboard");
    show("setup-screen");
    var list = $("setup-list");
    var missing = [];
    if (!CLIENT_ID) missing.push("<li><code>GOOGLE_CLIENT_ID</code> — Google Cloud OAuth 웹 클라이언트 ID</li>");
    if (!RELAY_URL) missing.push("<li><code>RELAY_URL</code> — Render 웹 서비스 주소</li>");
    list.innerHTML = missing.join("");
  }

  function showLoginError(message) {
    var element = $("login-error");
    if (!element) return;
    element.textContent = message || "";
    element.hidden = !message;
  }

  function showLogin() {
    hide("dashboard");
    hide("setup-screen");
    show("login-screen");
    showLoginError("");
    renderGoogleButton();
  }

  function loadGis() {
    return new Promise(function (resolve, reject) {
      if (window.google && window.google.accounts && window.google.accounts.id) return resolve();
      var existing = document.getElementById("gis-script");
      if (existing) {
        existing.addEventListener("load", function () { resolve(); });
        existing.addEventListener("error", function () { reject(new Error("Google 로그인을 불러오지 못했어요.")); });
        return;
      }
      var script = document.createElement("script");
      script.id = "gis-script";
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.defer = true;
      script.onload = function () { resolve(); };
      script.onerror = function () { reject(new Error("Google 로그인을 불러오지 못했어요.")); };
      document.head.appendChild(script);
    });
  }

  function renderGoogleButton() {
    loadGis()
      .then(function () {
        window.google.accounts.id.initialize({
          client_id: CLIENT_ID,
          callback: handleCredential,
          ux_mode: "popup",
          auto_select: false,
        });
        var slot = $("gsi-button");
        slot.innerHTML = "";
        window.google.accounts.id.renderButton(slot, {
          type: "standard",
          theme: "outline",
          size: "large",
          text: "signin_with",
          shape: "pill",
          logo_alignment: "left",
          width: 280,
          locale: "ko",
        });
      })
      .catch(function (error) {
        showLoginError(error.message);
      });
  }

  function handleCredential(response) {
    if (!response || !response.credential) return;
    showLoginError("");
    api("/api/auth/google", {
      method: "POST",
      auth: false,
      body: { credential: response.credential },
    })
      .then(function (data) {
        saveSession(data);
        showDashboard();
      })
      .catch(function (error) {
        if (error.message === "unauthorized") return;
        showLoginError(error.message);
      });
  }

  function logout(message) {
    stopPolling();
    clearSession();
    state.items = [];
    state.answeredIds = [];
    state.feedSignature = "";
    var feed = $("room-feed");
    if (feed) feed.innerHTML = "";
    showLogin();
    if (message) showLoginError(message);
  }

  /* ─────────────────────────────── 대시보드 ─────────────────────────────── */
  function showDashboard() {
    hide("login-screen");
    hide("setup-screen");
    show("dashboard");
    setText("user-email", state.session ? state.session.email : "");

    var savedTab = readStore(STORE_KEYS.tab);
    state.tab = savedTab === "room" ? "room" : "office";
    var savedMode = readStore(STORE_KEYS.mode);
    state.mode = savedMode === "meeting" ? "meeting" : "single";
    var savedTurns = Number(readStore(STORE_KEYS.turns));
    state.turns = MEETING_TURNS.indexOf(savedTurns) >= 0 ? savedTurns : 4;
    state.tidyBefore = Number(readStore(STORE_KEYS.tidy) || 0) || 0;

    applyTab();
    applyMode();
    applyTurns();
    $("room-undo").hidden = !state.tidyBefore;

    refreshActive();
    startPolling();
  }

  function applyTab() {
    var tabs = document.querySelectorAll(".tab");
    for (var i = 0; i < tabs.length; i += 1) {
      var isActive = tabs[i].getAttribute("data-tab") === state.tab;
      tabs[i].classList.toggle("is-active", isActive);
      tabs[i].setAttribute("aria-selected", isActive ? "true" : "false");
    }
    $("panel-office").classList.toggle("is-active", state.tab === "office");
    $("panel-room").classList.toggle("is-active", state.tab === "room");
    writeStore(STORE_KEYS.tab, state.tab);
  }

  function applyMode() {
    var modes = document.querySelectorAll(".mode");
    for (var i = 0; i < modes.length; i += 1) {
      var isActive = modes[i].getAttribute("data-mode") === state.mode;
      modes[i].classList.toggle("is-active", isActive);
      modes[i].setAttribute("aria-selected", isActive ? "true" : "false");
    }
    $("turn-pills").hidden = state.mode !== "meeting";
    writeStore(STORE_KEYS.mode, state.mode);
    updateRoomPlaceholder();
  }

  function applyTurns() {
    var pills = document.querySelectorAll(".pill");
    for (var i = 0; i < pills.length; i += 1) {
      var isActive = Number(pills[i].getAttribute("data-turns")) === state.turns;
      pills[i].classList.toggle("is-active", isActive);
    }
    writeStore(STORE_KEYS.turns, String(state.turns));
    updateRoomPlaceholder();
  }

  function updateRoomPlaceholder() {
    var input = $("room-input");
    if (!input) return;
    input.placeholder = state.mode === "meeting" ? "회의 주제를 입력하세요" : "메시지를 입력하세요";
  }

  function refreshActive() {
    if (state.tab === "office") refreshOffice();
    else refreshRoom();
  }

  function startPolling() {
    stopPolling();
    var interval = state.tab === "office" ? POLL_MS.office : POLL_MS.room;
    state.pollTimer = window.setInterval(function () {
      if (document.hidden) return;
      refreshActive();
    }, interval);
  }

  function stopPolling() {
    if (state.pollTimer) {
      window.clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  /* ─────────────────────────────── 비서실 지시 ─────────────────────────────── */
  function refreshOffice(options) {
    options = options || {};
    return api("/api/agent-chat/feed?limit=60")
      .then(function (data) {
        var items = (data.items || []).filter(function (item) {
          return !item.meeting_id;
        });
        var pending = items.filter(function (item) { return item.status === "pending"; });
        setText("office-status", pending.length ? "답변을 기다려요" : "");

        var done = items.filter(function (item) { return item.status === "done" && item.reply; });
        var ids = done.map(function (item) { return item.id; });
        if (ids.join(",") !== state.answeredIds.join(",")) {
          state.answeredIds = ids;
          renderAnswers(done);
        }

        // 화면에 띄운 즉시 ack
        var unacked = done
          .filter(function (item) { return !item.acked; })
          .map(function (item) { return item.id; });
        if (unacked.length) {
          api("/api/muse-chat/replies/ack", { method: "POST", body: { ids: unacked } }).catch(function () {});
        }
      })
      .catch(function (error) {
        if (options.quiet || error.message === "unauthorized") return;
        toast(error.message);
      });
  }

  function renderAnswers(items) {
    var container = $("office-answers");
    if (!items.length) {
      container.innerHTML =
        '<p class="empty-state">아직 받은 답변이 없어요. 위에서 첫 지시를 보내 보세요.</p>';
      return;
    }
    var html = items
      .map(function (item) {
        var persona = personaOf(item.source);
        return (
          '<article class="answer-card">' +
          '<div class="answer-head">' +
          '<span class="who ' + persona.className + '">' + persona.avatar + " " + escapeHtml(persona.label) + "</span>" +
          '<span class="time">' + escapeHtml(clock(item.replied_at || item.created_at)) + "</span>" +
          "</div>" +
          '<p class="answer-question">Q. ' + escapeHtml(topicOf(item)) + "</p>" +
          '<div class="answer-body">' + formatText(item.reply) + "</div>" +
          "</article>"
        );
      })
      .join("");
    container.innerHTML = html;
  }

  function sendOffice() {
    var input = $("office-message");
    var text = String(input.value || "").trim();
    if (!text) {
      toast("보낼 내용을 입력해 주세요.");
      return;
    }
    if (state.sending) return;
    state.sending = true;
    var button = $("office-send");
    button.disabled = true;

    api("/api/muse-chat/send", {
      method: "POST",
      body: { message: text, meeting_turns: 1, target: state.target },
    })
      .then(function () {
        input.value = "";
        setText("office-status", "답변을 기다려요");
        toast(state.target === "pickle" ? "피클 AI에게 전달했어요." : "메타 뮤즈에게 전달했어요.");
        return refreshOffice();
      })
      .catch(function (error) {
        if (error.message !== "unauthorized") toast(error.message);
      })
      .then(function () {
        state.sending = false;
        button.disabled = false;
      });
  }

  /* ─────────────────────────────── 채팅방 ─────────────────────────────── */
  function refreshRoom(options) {
    options = options || {};
    return api("/api/agent-chat/feed?limit=120")
      .then(function (data) {
        state.items = (data.items || []).slice();
        var pending = state.items.filter(function (item) { return item.status === "pending"; });
        setText("room-status", pending.length ? "다음 답변을 기다려요" : "");
        renderFeed();
      })
      .catch(function (error) {
        if (options.quiet || error.message === "unauthorized") return;
        toast(error.message);
      });
  }

  function visibleItems() {
    if (!state.tidyBefore) return state.items;
    return state.items.filter(function (item) {
      return parseTime(item.created_at) >= state.tidyBefore;
    });
  }

  function feedSignature(items) {
    return items
      .map(function (item) {
        return item.id + ":" + item.status + ":" + (item.reply || "").length;
      })
      .join("|");
  }

  function renderFeed(force) {
    var container = $("room-feed");
    var items = visibleItems();
    var signature = feedSignature(items) + "|tidy:" + state.tidyBefore;
    if (!force && signature === state.feedSignature) return;
    state.feedSignature = signature;

    if (!items.length) {
      container.innerHTML =
        '<p class="empty-state">아직 대화가 없어요. 아래에서 1회 질문을 보내거나 자동 회의를 켜 보세요.</p>';
      return;
    }

    var parts = [];
    if (state.tidyBefore && state.items.length > items.length) {
      parts.push('<div class="tidy-divider">정리한 지점 · 이전 대화 숨김</div>');
    }

    items.forEach(function (item) {
      var meeting = Boolean(item.meeting_id);
      var turnIndex = Number(item.turn_index || 1);
      var maxTurns = Number(item.max_turns || 1);
      var badge = meeting && maxTurns > 1 ? turnIndex + "/" + maxTurns : "";

      if (!meeting) {
        parts.push(myBubble(item.message, item.created_at, ""));
      } else if (turnIndex <= 1) {
        // 1턴: 머리말을 떼고 주제 원문만
        parts.push(myBubble(topicOf(item), item.created_at, badge));
      } else {
        // 2턴 이후 중계문은 가운데 한 줄 배지로 접는다
        var next = personaOf(item.source);
        parts.push(
          '<div class="relay-badge">🤝 회의 ' +
            escapeHtml(turnIndex + "/" + maxTurns) +
            " · " +
            escapeHtml(next.label) +
            "에게 전달 중</div>"
        );
      }

      if (item.status === "done" && item.reply) {
        parts.push(personaBubble(item.source, item.reply, item.replied_at || item.created_at, badge));
      } else {
        parts.push(typingRow(item.source));
      }
    });

    container.innerHTML = parts.join("");
    container.scrollTop = container.scrollHeight;
  }

  function myBubble(text, at, badge) {
    return (
      '<div class="bubble-row me">' +
      '<div class="bubble-col me">' +
      '<div class="meta">' +
      (badge ? '<span class="turn-badge">' + escapeHtml(badge) + "</span>" : "") +
      "<span>나</span><span>" + escapeHtml(clock(at)) + "</span>" +
      "</div>" +
      '<div class="bubble me">' + formatText(text) + "</div>" +
      "</div></div>"
    );
  }

  function personaBubble(source, text, at, badge) {
    var persona = personaOf(source);
    return (
      '<div class="bubble-row them">' +
      '<div class="avatar ' + persona.className + '" aria-hidden="true">' + persona.avatar + "</div>" +
      '<div class="bubble-col">' +
      '<div class="meta">' +
      '<span class="name ' + persona.className + '">' + escapeHtml(persona.label) + "</span>" +
      (badge ? '<span class="turn-badge">' + escapeHtml(badge) + "</span>" : "") +
      "<span>" + escapeHtml(clock(at)) + "</span>" +
      "</div>" +
      '<div class="bubble ' + persona.className + '">' + formatText(text) + "</div>" +
      "</div></div>"
    );
  }

  function typingRow(source) {
    var persona = personaOf(source);
    return (
      '<div class="bubble-row them">' +
      '<div class="avatar ' + persona.className + '" aria-hidden="true">' + persona.avatar + "</div>" +
      '<div class="typing"><i></i><i></i><i></i></div>' +
      "</div>"
    );
  }

  function sendRoom() {
    var input = $("room-input");
    var text = String(input.value || "").trim();
    if (!text) {
      toast("메시지를 입력해 주세요.");
      return;
    }
    if (state.sending) return;
    state.sending = true;
    var button = $("room-send");
    button.disabled = true;

    var meeting = state.mode === "meeting";
    var body = {
      message: text,
      meeting_turns: meeting ? state.turns : 1,
    };
    if (!meeting) body.target = "muse";

    api("/api/muse-chat/send", { method: "POST", body: body })
      .then(function () {
        input.value = "";
        input.style.height = "auto";
        setText("room-status", "다음 답변을 기다려요");
        return refreshRoom();
      })
      .catch(function (error) {
        if (error.message !== "unauthorized") toast(error.message);
      })
      .then(function () {
        state.sending = false;
        button.disabled = false;
      });
  }

  function tidy() {
    var items = state.items;
    if (!items.length) {
      toast("정리할 대화가 없어요.");
      return;
    }
    var last = items[items.length - 1];
    state.tidyBefore = parseTime(last.created_at) || Date.now();
    writeStore(STORE_KEYS.tidy, String(state.tidyBefore));
    $("room-undo").hidden = false;
    renderFeed(true);
    toast("화면에서만 정리했어요. 기록은 그대로 남아 있어요.");
  }

  function undoTidy() {
    state.tidyBefore = 0;
    removeStore(STORE_KEYS.tidy);
    $("room-undo").hidden = true;
    renderFeed(true);
  }

  /* ─────────────────────────────── 이벤트 ─────────────────────────────── */
  function bindUi() {
    var tabs = document.querySelectorAll(".tab");
    for (var i = 0; i < tabs.length; i += 1) {
      tabs[i].addEventListener("click", function (event) {
        state.tab = event.currentTarget.getAttribute("data-tab");
        applyTab();
        state.feedSignature = "";
        refreshActive();
        startPolling();
      });
    }

    var segs = document.querySelectorAll(".seg");
    for (var j = 0; j < segs.length; j += 1) {
      segs[j].addEventListener("click", function (event) {
        state.target = event.currentTarget.getAttribute("data-target");
        for (var k = 0; k < segs.length; k += 1) {
          var isActive = segs[k] === event.currentTarget;
          segs[k].classList.toggle("is-active", isActive);
          segs[k].setAttribute("aria-checked", isActive ? "true" : "false");
        }
      });
    }

    var modes = document.querySelectorAll(".mode");
    for (var m = 0; m < modes.length; m += 1) {
      modes[m].addEventListener("click", function (event) {
        state.mode = event.currentTarget.getAttribute("data-mode");
        applyMode();
      });
    }

    var pills = document.querySelectorAll(".pill");
    for (var p = 0; p < pills.length; p += 1) {
      pills[p].addEventListener("click", function (event) {
        state.turns = Number(event.currentTarget.getAttribute("data-turns")) || 4;
        applyTurns();
      });
    }

    $("office-send").addEventListener("click", sendOffice);
    $("room-send").addEventListener("click", sendRoom);
    $("room-tidy").addEventListener("click", tidy);
    $("room-undo").addEventListener("click", undoTidy);
    $("logout-button").addEventListener("click", function () {
      logout("로그아웃했어요.");
    });

    $("office-message").addEventListener("keydown", function (event) {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        sendOffice();
      }
    });

    var roomInput = $("room-input");
    roomInput.addEventListener("input", function () {
      roomInput.style.height = "auto";
      roomInput.style.height = Math.min(roomInput.scrollHeight, 110) + "px";
    });
    roomInput.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        sendRoom();
      }
    });

    document.addEventListener("visibilitychange", function () {
      if (!document.hidden && state.session) refreshActive();
    });
  }

  function boot() {
    bindUi();
    if (!RELAY_URL || !CLIENT_ID) {
      showSetup();
      return;
    }
    var session = loadSession();
    if (session) {
      state.session = session;
      showDashboard();
    } else {
      showLogin();
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
