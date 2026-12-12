// interactions.js — Spring Segmented・Elastic Slider・Tilt Card・Magnetic・Toast・ⓘツールチップ等の共通UI動きを担当するモジュール

/**
 * Spring Segmented（バネで滑る切替タブ）を初期化し、選択時に白いガラスピルを滑らかに移動させる。
 * container: .spring-segmented要素, onChange: 値変更時コールバック(value) → 戻り値: { refresh, selectByValue }
 */
export function initSpringSegmented(container, onChange) {
  if (!container) return { refresh: () => {}, selectByValue: () => {} };
  const thumb = container.querySelector(".spring-segmented-thumb");
  const buttons = Array.from(container.querySelectorAll("button[data-value]"));

  // 選択されたボタンの位置と幅を測り、背景の白いピルをぴたりと重ねる
  const positionThumb = (activeBtn) => {
    if (!thumb || !activeBtn) return;
    const left = activeBtn.offsetLeft;
    const width = activeBtn.offsetWidth;
    thumb.style.width = `${width}px`;
    thumb.style.transform = `translateX(${left - 4}px)`;
  };

  // ボタンの選択状態を切り替え、必要なら呼び出し元の処理（コールバック）を呼ぶ
  const selectButton = (btn, emit = false) => {
    buttons.forEach((b) => {
      const active = b === btn;
      b.classList.toggle("is-selected", active);
      b.setAttribute("aria-pressed", active ? "true" : "false");
    });
    positionThumb(btn);
    if (emit && onChange) {
      onChange(btn.dataset.value);
    }
  };

  buttons.forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.disabled) return;
      selectButton(btn, true);
    });
  });

  // 初期表示時や画面リサイズ時にピルの幅と位置を正しく合わせ直す
  const refresh = () => {
    const current = buttons.find((b) => b.classList.contains("is-selected")) || buttons[0];
    if (current) positionThumb(current);
  };

  requestAnimationFrame(refresh);
  window.addEventListener("resize", refresh);
  return {
    refresh,
    selectByValue: (val, emit = false) => {
      const match = buttons.find((b) => b.dataset.value === val);
      if (match) selectButton(match, emit);
    }
  };
}

/**
 * Elastic Slider（端まで引くとわずかに伸びる弾性スライダー）の動きを取り付ける。
 * root: 親コンテナ要素 → 戻り値: なし
 */
export function initElasticSliders(root = document) {
  const ranges = root.querySelectorAll("input[type='range'].studio-range");
  ranges.forEach((range) => {
    if (range.dataset.elasticBound === "1") return;
    range.dataset.elasticBound = "1";
    const wrap = range.closest(".elastic-range-wrap");

    // 端（2%以下または98%以上）に近づくとゴムが引っ張られるように少し伸ばす
    const updateStretch = () => {
      if (!wrap) return;
      const min = Number(range.min || 0);
      const max = Number(range.max || 100);
      const val = Number(range.value);
      const ratio = max > min ? (val - min) / (max - min) : 0.5;
      wrap.classList.toggle("is-stretching-left", ratio <= 0.02);
      wrap.classList.toggle("is-stretching-right", ratio >= 0.98);
    };

    const clearStretch = () => {
      if (!wrap) return;
      wrap.classList.remove("is-stretching-left", "is-stretching-right");
    };

    range.addEventListener("input", updateStretch);
    range.addEventListener("change", clearStretch);
    range.addEventListener("pointerup", clearStretch);
  });
}

/**
 * Magnetic（カーソルへ吸い寄せられるボタン）と Tilt Card（3D傾きカード）を設定する。
 * root: 親コンテナ要素 → 戻り値: なし
 */
export function initMagneticAndTilt(root = document) {
  const reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reducedMotion) return;

  root.querySelectorAll(".btn-magnetic").forEach((btn) => {
    if (btn.dataset.magneticBound === "1") return;
    btn.dataset.magneticBound = "1";
    btn.addEventListener("pointermove", (e) => {
      if (btn.disabled) return;
      const rect = btn.getBoundingClientRect();
      const dx = (e.clientX - (rect.left + rect.width / 2)) * 0.14;
      const dy = (e.clientY - (rect.top + rect.height / 2)) * 0.14;
      btn.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`;
    });
    btn.addEventListener("pointerleave", () => {
      btn.style.transform = "";
    });
  });

  root.querySelectorAll(".tilt-card").forEach((card) => {
    if (card.dataset.tiltBound === "1") return;
    card.dataset.tiltBound = "1";
    card.addEventListener("pointermove", (e) => {
      const rect = card.getBoundingClientRect();
      const px = (e.clientX - rect.left) / Math.max(1, rect.width) - 0.5;
      const py = (e.clientY - rect.top) / Math.max(1, rect.height) - 0.5;
      const rx = (-py * 3.5).toFixed(2);
      const ry = (px * 3.5).toFixed(2);
      card.style.transform = `perspective(760px) rotateX(${rx}deg) rotateY(${ry}deg) translateY(-2px)`;
    });
    card.addEventListener("pointerleave", () => {
      card.style.transform = "";
    });
  });
}

/**
 * 画面右上にスプリング通知（Toast）を一時表示する。XSS（悪意あるHTMLの差し込み）防止のため textContent のみ使用する。
 * message: 表示したい日本語メッセージ → 戻り値: なし
 */
export function showToast(message) {
  const container = document.getElementById("toast-container");
  if (!container) return;

  const pill = document.createElement("div");
  pill.className = "toast-pill";
  pill.setAttribute("role", "status");
  pill.textContent = message;
  container.appendChild(pill);

  // 約2.8秒後にふわっと消して DOM（HTMLの部品ツリー）から片付ける
  setTimeout(() => {
    pill.style.opacity = "0";
    pill.style.transform = "translateY(-8px) scale(0.95)";
    pill.style.transition = "opacity 0.2s ease, transform 0.2s ease";
    setTimeout(() => pill.remove(), 220);
  }, 2800);
}

/**
 * 専門用語横の「ⓘ」ボタンを押すと例え話解説が出るツールチップ管理を初期化する。
 * textContent だけを使い、画面の端ではみ出さないよう位置を自動補正する。
 * 引数なし → 戻り値: なし
 */
export function initInfoTooltips() {
  let popover = document.getElementById("vdl-info-popover");
  if (!popover) {
    popover = document.createElement("div");
    popover.id = "vdl-info-popover";
    popover.className = "info-tip-popover is-hidden";
    popover.setAttribute("role", "tooltip");
    document.body.appendChild(popover);
  }

  let activeTrigger = null;
  let pinned = false;
  let lastOpenedMs = 0;

  const hide = () => {
    popover.classList.remove("is-open");
    popover.classList.add("is-hidden");
    activeTrigger = null;
    pinned = false;
  };

  // ボタンの上下左右どちらに出せば画面内（viewport）から飛び出さないかを計算して表示する
  const show = (btn, pin = false) => {
    const text = btn.dataset.tip || "";
    if (!text) return;
    activeTrigger = btn;
    pinned = pin;
    lastOpenedMs = Date.now();
    popover.textContent = text;
    popover.classList.remove("is-hidden");

    const rect = btn.getBoundingClientRect();
    const pRect = popover.getBoundingClientRect();
    const pad = 10;
    let left = rect.left + rect.width / 2 - pRect.width / 2;
    left = Math.max(pad, Math.min(window.innerWidth - pRect.width - pad, left));
    let top = rect.bottom + 8;
    if (top + pRect.height > window.innerHeight - pad) {
      top = Math.max(pad, rect.top - pRect.height - 8);
    }

    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
    popover.classList.add("is-open");
  };

  // イベント委譲（親要素でまとめて受け取る仕組み）により動的に追加されたカードでも動作する
  document.addEventListener("pointerover", (e) => {
    const btn = e.target.closest(".info-tip-btn");
    if (!btn || pinned) return;
    show(btn, false);
  });

  document.addEventListener("pointerout", (e) => {
    const btn = e.target.closest(".info-tip-btn");
    if (!btn || pinned) return;
    hide();
  });

  document.addEventListener("click", (e) => {
    const btn = e.target.closest(".info-tip-btn");
    if (btn) {
      e.stopPropagation();
      if (activeTrigger === btn && pinned && Date.now() - lastOpenedMs > 180) {
        hide();
      } else {
        show(btn, true);
      }
      return;
    }
    if (activeTrigger && !popover.contains(e.target)) {
      hide();
    }
  });

  window.addEventListener("scroll", () => {
    if (activeTrigger) hide();
  }, { passive: true });
}
