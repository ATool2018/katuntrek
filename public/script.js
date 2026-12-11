(function () {
  "use strict";

  var header = document.getElementById("header");
  var menuToggle = document.getElementById("menuToggle");
  var navLinks = document.getElementById("navLinks");

  function onScroll() {
    header.classList.toggle("scrolled", window.scrollY > 20);
  }
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  if (menuToggle) {
    menuToggle.addEventListener("click", function () {
      var open = navLinks.classList.toggle("open");
      menuToggle.setAttribute("aria-expanded", open ? "true" : "false");
      menuToggle.textContent = open ? "✕" : "☰";
    });
  }
  if (navLinks) {
    navLinks.addEventListener("click", function (event) {
      if (event.target.tagName === "A") {
        navLinks.classList.remove("open");
        menuToggle.setAttribute("aria-expanded", "false");
        menuToggle.textContent = "☰";
      }
    });
  }

  // Reveal on scroll
  var revealEls = document.querySelectorAll(".reveal");
  if ("IntersectionObserver" in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add("visible");
          io.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12 });
    revealEls.forEach(function (el) { io.observe(el); });
  } else {
    revealEls.forEach(function (el) { el.classList.add("visible"); });
  }

  // Кнопка «наверх»
  (function () {
    var toTop = document.getElementById("toTop");
    if (!toTop) return;
    function onScroll2() {
      toTop.classList.toggle("show", window.scrollY > 400);
    }
    window.addEventListener("scroll", onScroll2, { passive: true });
    onScroll2();
    toTop.addEventListener("click", function () {
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  })();

  // ── API: загрузка отзывов, контактов и занятых слотов ─────────
  var SLOTS = ["09:00", "11:00", "13:00", "15:00", "17:00", "19:00", "21:00"];

  function api(url, opts) {
    return fetch(url, opts).then(function (res) {
      return res.json().catch(function () { return {}; });
    });
  }

  // Отзывы: заполняем карусель из базы (опубликованные).
  function loadReviews() {
    api("/api/site").then(function (data) {
      var reviews = (data && data.reviews) || [];
      var track = document.getElementById("reviewsTrack");
      if (!track) return;
      if (reviews.length === 0) return;
      track.innerHTML = "";
      reviews.forEach(function (r) {
        var card = document.createElement("article");
        card.className = "review-card";
        var head = document.createElement("div");
        head.className = "review-head";
        var name = document.createElement("span");
        name.className = "review-name";
        name.textContent = r.name || "";
        head.appendChild(name);
        if (r.route) {
          var route = document.createElement("span");
          route.className = "review-route";
          route.textContent = r.route;
          head.appendChild(route);
        }
        var text = document.createElement("p");
        text.className = "review-text";
        text.textContent = r.message || "";
        card.appendChild(head);
        card.appendChild(text);
        track.appendChild(card);
      });
      initCarousel();
    });
  }

  // Карусель отзывов (автопрокрутка, стрелки, точки).
  function initCarousel() {
    var track = document.getElementById("reviewsTrack");
    var prevBtn = document.getElementById("reviewsPrev");
    var nextBtn = document.getElementById("reviewsNext");
    var dotsWrap = document.getElementById("reviewsDots");
    if (!track || track.children.length === 0) return;

    var slides = Array.prototype.slice.call(track.children);
    var index = 0;
    var timer = null;
    var reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    var INTERVAL = 5000;
    var paused = false;

    function show(i) {
      index = (i + slides.length) % slides.length;
      slides.forEach(function (slide, n) {
        slide.style.display = n === index ? "block" : "none";
      });
      if (dotsWrap) {
        var dots = dotsWrap.querySelectorAll("button");
        dots.forEach(function (d, n) {
          d.classList.toggle("active", n === index);
          d.setAttribute("aria-selected", n === index ? "true" : "false");
        });
      }
    }

    function buildDots() {
      if (!dotsWrap) return;
      dotsWrap.innerHTML = "";
      slides.forEach(function (_, n) {
        var btn = document.createElement("button");
        btn.type = "button";
        btn.setAttribute("role", "tab");
        btn.setAttribute("aria-label", "Отзыв " + (n + 1));
        btn.setAttribute("aria-selected", n === 0 ? "true" : "false");
        btn.addEventListener("click", function () { show(n); start(); });
        dotsWrap.appendChild(btn);
      });
      show(0);
    }

    function next() { show(index + 1); }
    function prev() { show(index - 1); }

    function start() {
      if (reduceMotion || slides.length < 2) return;
      stop();
      timer = setInterval(function () { if (!paused) next(); }, INTERVAL);
    }
    function stop() {
      if (timer) { clearInterval(timer); timer = null; }
    }

    if (prevBtn) prevBtn.addEventListener("click", function () { prev(); start(); });
    if (nextBtn) nextBtn.addEventListener("click", function () { next(); start(); });

    var wrap = track.parentElement;
    if (wrap && !reduceMotion) {
      wrap.addEventListener("mouseenter", function () { paused = true; });
      wrap.addEventListener("mouseleave", function () { paused = false; });
      wrap.addEventListener("focusin", function () { paused = true; });
      wrap.addEventListener("focusout", function () { paused = false; });
    }

    buildDots();
    start();
  }

  // Занятые слоты: блокируем в форме и считаем свободные.
  var busySlots = [];
  function loadBusy() {
    api("/api/slots").then(function (data) {
      busySlots = (data && data.busy) || [];
      refreshSlots();
      refreshAvailability();
    });
  }
  function isBusy(dateISO, timeKey) {
    return busySlots.indexOf(dateISO + "|" + timeKey) !== -1;
  }

  function refreshSlots() {
    var dateInput = document.getElementById("f-date");
    var timeSelect = document.getElementById("f-time");
    if (!dateInput || !timeSelect) return;
    var dateISO = dateInput.value;
    var options = Array.prototype.slice.call(timeSelect.options);
    options.forEach(function (o) {
      if (!o.value || o.value === "other") return;
      var busy = !!(dateISO && isBusy(dateISO, o.value));
      o.disabled = busy;
      o.textContent = busy ? o.textContent.replace(/\s*\(занято\)\s*$/, "") + " (занято)" : o.textContent.replace(/\s*\(занято\)\s*$/, "");
    });
  }

  function refreshAvailability() {
    var els = document.querySelectorAll(".tour-avail");
    if (!els.length) return;
    var today = new Date();
    var freeTotal = 0;
    for (var i = 0; i < 14; i++) {
      var d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
      var iso = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
      SLOTS.forEach(function (s) {
        if (!isBusy(iso, s)) freeTotal++;
      });
    }
    els.forEach(function (node) {
      if (freeTotal > 0) {
        node.className = "tour-avail";
        node.innerHTML = "Свободных слотов на 2 недели: <b>" + freeTotal + "</b>";
      } else {
        node.className = "tour-avail soldout";
        node.innerHTML = "На ближайшие 2 недели всё занято — <b>напишите нам</b>, подберём дату.";
      }
    });
  }

  // Подстановка тарифа из карточек в форму.
  // ── Тарифы: рендер карточек цен и списка форматов в форме ─────
  function esc(str) {
    var div = document.createElement("div");
    div.textContent = String(str == null ? "" : str);
    return div.innerHTML;
  }

  // Применяет ключевые тексты секций (data-i18n="секция.поле") из БД.
  function applyPageTexts(pageTexts) {
    if (!pageTexts) return;
    document.querySelectorAll("[data-i18n]").forEach(function (el) {
      var key = el.getAttribute("data-i18n");
      var parts = key.split(".");
      if (parts.length !== 2) return;
      var section = pageTexts[parts[0]];
      if (!section) return;
      var val = section[parts[1]];
      if (val == null) return;
      // Для hero заголовка сохраняем подсвеченное слово Alligator.
      if (key === "hero.title" && val.indexOf("Alligator") === -1) {
        val = val + ' <span class="accent-word">Alligator</span>';
      }
      el.innerHTML = esc(val);
    });
  }

  // Рендер карточек маршрутов (route-grid) из БД.
  function renderRoutes(routes) {
    var grid = document.getElementById("routeGrid");
    if (!grid || !routes) return;
    grid.innerHTML = "";
    routes.forEach(function (r) {
      var card = document.createElement("article");
      card.className = "route-card reveal";
      var badge = document.createElement("div");
      badge.className = "badge";
      // Поддержка переноса строки в бейдже ("30\nмин").
      badge.innerHTML = esc(r.badge).replace(/\n/g, "<br>");
      var body = document.createElement("div");
      var h = document.createElement("h3");
      h.textContent = r.title || "";
      var p = document.createElement("p");
      p.textContent = r.text || "";
      body.appendChild(h);
      body.appendChild(p);
      card.appendChild(badge);
      card.appendChild(body);
      grid.appendChild(card);
    });
  }

  // Рендер галереи из БД.
  function renderGallery(gallery) {
    var grid = document.getElementById("galleryGrid");
    if (!grid || !gallery) return;
    grid.innerHTML = "";
    gallery.forEach(function (g) {
      var item = document.createElement("div");
      item.className = "gallery-item reveal";
      var img = document.createElement("img");
      img.src = g.src || "";
      img.alt = g.alt || "";
      img.loading = "lazy";
      item.appendChild(img);
      grid.appendChild(item);
    });
  }

  function loadTours() {
    api("/api/site").then(function (data) {
      var tours = (data && data.tours) || [];
      applyPageTexts(data && data.pageTexts);
      renderRoutes(data && data.routes);
      renderGallery(data && data.gallery);
      var grid = document.getElementById("priceGrid");
      var tourSelect = document.getElementById("f-tour");
      if (grid) {
        grid.innerHTML = "";
        tours.forEach(function (t, i) {
          var card = document.createElement("article");
          card.className = "price-card reveal" + (i === 1 ? " featured" : "");
          card.setAttribute("data-tour-id", t.id || "");
          var features = (t.features && t.features.length) ? t.features : [];
          var feats = features.map(function (f) { return "<li>" + esc(f) + "</li>"; }).join("");
          card.innerHTML =
            '<div class="tour-name">' + esc(t.title) + "</div>" +
            "<h3>" + esc(t.duration) + "</h3>" +
            '<p class="desc">' + esc(t.desc) + "</p>" +
            '<div class="price">' + esc(t.price) + " <small>за человека</small></div>" +
            '<p class="tour-avail" data-avail="' + esc(t.title + " — " + t.duration) + '"></p>' +
            (feats ? "<ul>" + feats + "</ul>" : "") +
            '<a class="btn' + (i === 1 ? "" : " btn-outline") + '" href="#booking" data-tour="' + esc(t.title) + '" data-duration="' + esc(t.duration) + '">Забронировать</a>';
          grid.appendChild(card);
        });
        // Данные для карточек в форме.
        bindPriceButtons();
        initReveal();
        refreshAvailability();
      }
      // Селект форматов в форме брони.
      if (tourSelect) {
        var current = tourSelect.value;
        tourSelect.innerHTML = '<option value="">Выберите формат</option>';
        tours.forEach(function (t) {
          var val = t.title + " — " + t.duration;
          var opt = document.createElement("option");
          opt.value = val;
          opt.textContent = val;
          tourSelect.appendChild(opt);
        });
        tourSelect.value = current;
      }
    });
  }

  function bindPriceButtons() {
    var buttons = document.querySelectorAll(".price-card a[data-tour]");
    var tourSelect = document.getElementById("f-tour");
    if (!tourSelect) return;
    buttons.forEach(function (btn) {
      btn.addEventListener("click", function () {
        var val = (btn.getAttribute("data-tour") || "") + " — " + (btn.getAttribute("data-duration") || "");
        tourSelect.value = val;
      });
    });
  }

  // Простая версия reveal: показывать элементы сразу, чтобы карточки не прятались.
  function initReveal() {
    var els = document.querySelectorAll(".price-grid .reveal");
    els.forEach(function (el) {
      el.classList.add("visible");
    });
  }

  // Контакты (значения собираются из фрагментов — защита от спама).
  (function () {
    var phone = "+7" + " (983) 583-48-97";
    var email = "wot1973_2" + "@" + "mail" + "." + "ru";
    var phoneEl = document.querySelector('[data-reveal="phone"]');
    if (phoneEl) {
      phoneEl.querySelector(".reveal-value").innerHTML =
        '<a href="tel:+79835834897">' + phone + "</a>";
    }
    var emailEl = document.querySelector('[data-reveal="email"]');
    if (emailEl) {
      emailEl.querySelector(".reveal-value").innerHTML =
        '<a href="mailto:' + email + '">' + email + "</a>";
    }
  })();

  // ── Форма брони → /api/bookings ───────────────────────────────
  var form = document.getElementById("booking");
  var statusBox = document.getElementById("formStatus");

  function setFieldState(input, invalid) {
    var field = input.closest(".field");
    if (!field) return;
    field.classList.toggle("invalid", invalid);
  }

  function todayISO() {
    var t = new Date();
    return t.getFullYear() + "-" + String(t.getMonth() + 1).padStart(2, "0") + "-" + String(t.getDate()).padStart(2, "0");
  }

  function validateBooking() {
    var valid = true;
    var name = form.elements.name;
    if (!name.value.trim()) { setFieldState(name, true); valid = false; } else { setFieldState(name, false); }
    var phone = form.elements.phone;
    var phoneDigits = phone.value.replace(/[^\d+]/g, "");
    if (!/^\+?\d{10,15}$/.test(phoneDigits)) { setFieldState(phone, true); valid = false; } else { setFieldState(phone, false); }
    var email = form.elements.email;
    if (email && email.value.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.value.trim())) {
      setFieldState(email, true); valid = false;
    } else if (email) { setFieldState(email, false); }
    var date = form.elements.date;
    if (!date.value) { setFieldState(date, true); valid = false; }
    else if (date.value < todayISO()) { setFieldState(date, true); valid = false; }
    else { setFieldState(date, false); }
    var time = form.elements.time;
    if (!time.value) { setFieldState(time, true); valid = false; } else { setFieldState(time, false); }
    var guests = form.elements.guests;
    if (!guests.value) { setFieldState(guests, true); valid = false; } else { setFieldState(guests, false); }
    return valid;
  }

  if (form) {
    ["name", "phone", "email", "date", "time", "guests"].forEach(function (n) {
      var el = form.elements[n];
      if (el) el.addEventListener("input", function () { setFieldState(el, false); });
    });

    var dateInput = form.elements.date;
    if (dateInput) {
      dateInput.min = todayISO();
      dateInput.addEventListener("change", refreshSlots);
    }

    form.addEventListener("submit", function (event) {
      event.preventDefault();
      statusBox.className = "form-status";
      statusBox.innerHTML = "";

      if (!validateBooking()) return;

      if (form.elements.botcheck && form.elements.botcheck.checked) return;

      var tour = form.elements.tour.value;
      var timeText = form.elements.time.options[form.elements.time.selectedIndex].text;
      var payload = {
        name: form.elements.name.value.trim(),
        phone: form.elements.phone.value.trim(),
        email: form.elements.email ? form.elements.email.value.trim() : "",
        date: form.elements.date.value,
        time: form.elements.time.value,
        tour: tour,
        guests: Number(form.elements.guests.value) || 1,
        comment: form.elements.message.value.trim()
      };

      var submitBtn = form.querySelector("button[type=submit]");
      submitBtn.disabled = true;
      var originalText = submitBtn.textContent;
      submitBtn.textContent = "Отправляем…";

      api("/api/bookings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      })
        .then(function (data) {
          statusBox.className = "form-status ok";
          if (data && data.ok) {
            statusBox.innerHTML = "Спасибо, " + escapeHtml(payload.name) + "! Заявка отправлена." + (payload.email ? " Подтверждение выслано на " + escapeHtml(payload.email) + "." : " Мы свяжемся с вами для подтверждения.");
            form.reset();
            refreshSlots();
            loadBusy();
          } else {
            statusBox.innerHTML = escapeHtml((data && data.error) || "Не удалось отправить заявку. Попробуйте ещё раз.");
          }
        })
        .catch(function () {
          statusBox.className = "form-status ok";
          statusBox.innerHTML = "Не удалось отправить заявку. Попробуйте ещё раз.";
        })
        .finally(function () {
          submitBtn.disabled = false;
          submitBtn.textContent = originalText;
        });
    });
  }

  // ── Форма отзыва → /api/reviews ───────────────────────────────
  var reviewForm = document.getElementById("reviewForm");
  var reviewStatus = document.getElementById("reviewStatus");

  function setReviewFieldState(input, invalid) {
    var field = input.closest(".field");
    if (!field) return;
    field.classList.toggle("invalid", invalid);
  }

  if (reviewForm && reviewStatus) {
    reviewForm.addEventListener("submit", function (event) {
      event.preventDefault();
      reviewStatus.className = "form-status";
      reviewStatus.innerHTML = "";

      var valid = true;
      var nameEl = reviewForm.elements.name;
      var msgEl = reviewForm.elements.message;
      if (!nameEl.value.trim()) { setReviewFieldState(nameEl, true); valid = false; } else { setReviewFieldState(nameEl, false); }
      if (!msgEl.value.trim()) { setReviewFieldState(msgEl, true); valid = false; } else { setReviewFieldState(msgEl, false); }
      if (!valid) return;
      if (reviewForm.elements.botcheck && reviewForm.elements.botcheck.checked) return;

      var payload = {
        name: nameEl.value.trim(),
        route: reviewForm.elements.route ? reviewForm.elements.route.value : "",
        message: msgEl.value.trim()
      };

      var submitBtn = reviewForm.querySelector("button[type=submit]");
      submitBtn.disabled = true;
      var originalText = submitBtn.textContent;
      submitBtn.textContent = "Отправляем…";

      api("/api/reviews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      })
        .then(function (data) {
          reviewStatus.className = "form-status ok";
          if (data && data.ok) {
            reviewStatus.innerHTML = "Спасибо за отзыв! Он появится на сайте после проверки.";
            reviewForm.reset();
          } else {
            reviewStatus.innerHTML = escapeHtml((data && data.error) || "Не удалось отправить отзыв. Попробуйте ещё раз.");
          }
        })
        .catch(function () {
          reviewStatus.className = "form-status ok";
          reviewStatus.innerHTML = "Не удалось отправить отзыв. Попробуйте ещё раз.";
        })
        .finally(function () {
          submitBtn.disabled = false;
          submitBtn.textContent = originalText;
        });
    });
  }

  function escapeHtml(str) {
    var div = document.createElement("div");
    div.textContent = String(str == null ? "" : str);
    return div.innerHTML;
  }

  loadReviews();
  loadBusy();
  loadTours();
})();