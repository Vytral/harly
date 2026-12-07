import { clientIp, enforceRateLimit } from "@/server/api/ratelimit";
import { withApi } from "@/server/api/respond";

export const runtime = "nodejs";

/**
 * GET /embed/widget.js , self-contained, dependency-free careers widget.
 *
 * A company drops this on their existing careers page:
 *
 *   <div id="harly-jobs-container"></div>
 *   <script src="https://<host>/embed/widget.js"
 *           data-pk="harly_pk_live_..." defer></script>
 *
 * It fetches the public API, renders a searchable job list with filters, and
 * offers an inline apply form (POSTing to the public intake endpoint) with a
 * hosted-apply fallback link. Styles are namespaced (`oh-`) and inherit the
 * host page's typography so it blends into any site.
 *
 * Attributes:
 *   data-pk         publishable API key
 *   data-container  target element id (default "harly-jobs-container")
 *   data-job        render ONLY this job's apply form (skip the board)
 *   data-theme      auto | light | dark  (default auto → inherits host)
 *   data-accent     #rrggbb accent colour (overrides the workspace brand colour)
 *   data-department preselect a department in the board filter
 *   data-limit      show at most N roles in the board (1-100)
 *   data-apply      "inline" to apply inside the widget instead of linking to
 *                   the hosted job page (jobs that ask for details the widget
 *                   cannot collect, such as education history, fall back to the
 *                   hosted form)
 *
 * Theming: every color is a CSS custom property scoped to `.oh-root`, so the
 * host can override any of them from its own stylesheet:
 *   --oh-accent  --oh-accent-ink  --oh-fg  --oh-muted  --oh-border  --oh-radius
 *   --oh-surface --oh-surface-2
 * The API's board accent seeds --oh-accent as a fallback; host CSS always wins.
 */
const WIDGET = String.raw`(function () {
  "use strict";
  var script = document.currentScript;
  if (!script) {
    var all = document.getElementsByTagName("script");
    script = all[all.length - 1];
  }
  var origin = new URL(script.src).origin;
  var pk = script.getAttribute("data-pk") || "";
  var containerId = script.getAttribute("data-container") || "harly-jobs-container";
  var singleJobSlug = script.getAttribute("data-job") || "";
  var theme = (script.getAttribute("data-theme") || "auto").toLowerCase();
  var accentAttr = script.getAttribute("data-accent") || "";
  var departmentPref = script.getAttribute("data-department") || "";
  var limitAttr = parseInt(script.getAttribute("data-limit") || "", 10);
  var maxRoles = limitAttr > 0 ? Math.min(limitAttr, 100) : 0;
  var inlineApply = (script.getAttribute("data-apply") || "").toLowerCase() === "inline";

  function api(path) {
    var url = origin + path;
    if (pk) url += (path.indexOf("?") === -1 ? "?" : "&") + "pk=" + encodeURIComponent(pk);
    return url;
  }

  // Interface text in the career site's language. The public API sends it
  // with every response (the ui and language fields); the English fallbacks
  // below cover only what shows before the first response arrives.
  var UI = {};
  var UI_LANG = "";
  function learnLanguage(data) {
    if (data && data.ui && typeof data.ui === "object") UI = data.ui;
    if (data && typeof data.language === "string") UI_LANG = data.language;
  }
  function T(key, fallback, title) {
    var text = typeof UI[key] === "string" && UI[key] ? UI[key] : fallback;
    return title == null ? text : text.split("{title}").join(title);
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function injectStyles() {
    if (document.getElementById("oh-widget-styles")) return;
    // Named theme presets fill in fg/surface/border pairs; "auto" leaves them
    // inheriting the host via currentColor/transparent so the widget is
    // effectively transparent chrome. Any of these can be overridden by the
    // host's own CSS targeting .oh-root.
    var themes =
      ".oh-root{" +
        "--oh-accent:#111827;--oh-accent-ink:#ffffff;" +
        "--oh-fg:currentColor;" +
        "--oh-muted:color-mix(in srgb, currentColor 62%, transparent);" +
        "--oh-border:color-mix(in srgb, currentColor 16%, transparent);" +
        "--oh-surface:transparent;" +
        "--oh-surface-2:color-mix(in srgb, currentColor 5%, transparent);" +
        "--oh-radius:12px;" +
      "}" +
      ".oh-root[data-theme='light']{" +
        "--oh-fg:#18181b;--oh-muted:#71717a;--oh-border:#e4e4e7;" +
        "--oh-surface:#ffffff;--oh-surface-2:#f4f4f5;" +
      "}" +
      ".oh-root[data-theme='dark']{" +
        "--oh-fg:#fafafa;--oh-muted:#a1a1aa;--oh-border:#27272a;" +
        "--oh-surface:#18181b;--oh-surface-2:#27272a;" +
      "}";
    var css =
      themes +
      ".oh-root{font-family:inherit;color:var(--oh-fg);line-height:1.5}" +
      ".oh-root *,.oh-root *::before,.oh-root *::after{box-sizing:border-box}" +
      ".oh-controls{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px}" +
      ".oh-input,.oh-select{padding:8px 10px;border:1px solid var(--oh-border);border-radius:var(--oh-radius);font:inherit;color:inherit;background:var(--oh-surface);flex:1;min-width:140px;transition:border-color .15s ease,box-shadow .15s ease}" +
      ".oh-input:focus,.oh-select:focus{outline:none;border-color:var(--oh-accent);box-shadow:0 0 0 3px color-mix(in srgb, var(--oh-accent) 22%, transparent)}" +
      ".oh-list{display:flex;flex-direction:column;gap:10px}" +
      ".oh-card{border:1px solid var(--oh-border);border-radius:calc(var(--oh-radius) + 4px);padding:16px;display:flex;justify-content:space-between;align-items:center;gap:12px;background:var(--oh-surface);transition:border-color .15s ease,transform .15s ease}" +
      ".oh-card h3{margin:0 0 4px;font-size:1.05em}" +
      ".oh-meta{font-size:.85em;color:var(--oh-muted)}" +
      ".oh-btn{padding:8px 14px;border:0;border-radius:var(--oh-radius);background:var(--oh-accent);color:var(--oh-accent-ink);cursor:pointer;font:inherit;font-weight:600;text-decoration:none;white-space:nowrap;transition:transform .12s ease,filter .15s ease}" +
      ".oh-btn:disabled{opacity:.55;cursor:not-allowed}" +
      ".oh-btn.secondary{background:var(--oh-surface-2);color:var(--oh-fg)}" +
      ".oh-btn:active{transform:scale(.97)}" +
      ".oh-field{display:flex;flex-direction:column;gap:4px;margin-bottom:12px}" +
      ".oh-consent label{display:flex;align-items:flex-start;gap:8px;font-size:.85em;font-weight:400}" +
      ".oh-consent input{margin-top:3px;accent-color:var(--oh-accent)}" +
      ".oh-field label{font-size:.85em;font-weight:600}" +
      ".oh-req{color:var(--oh-accent);margin-left:2px}" +
      ".oh-fielderr{font-size:.82em;color:#b91c1c}" +
      ".oh-info{font-size:.9em;color:var(--oh-muted);margin:0 0 12px;white-space:pre-line}" +
      ".oh-hint{font-size:.82em;color:var(--oh-muted)}" +
      ".oh-empty,.oh-error{padding:16px;color:var(--oh-muted)}" +
      ".oh-back{background:none;border:0;cursor:pointer;font:inherit;color:var(--oh-accent);padding:0;margin-bottom:12px}" +
      ".oh-note{font-size:.85em;color:var(--oh-muted);margin-top:8px}" +
      ".oh-turnstile{margin:12px 0}" +
      "@media (hover:hover){.oh-card:hover{border-color:color-mix(in srgb, currentColor 32%, transparent)}.oh-btn:hover{filter:brightness(1.06)}}" +
      "@media (prefers-reduced-motion:reduce){.oh-root *{transition:none!important}}";
    var style = el("style");
    style.id = "oh-widget-styles";
    style.appendChild(document.createTextNode(css));
    document.head.appendChild(style);
  }

  function applyTheme(root, board) {
    if (theme === "light" || theme === "dark") {
      root.setAttribute("data-theme", theme);
    }
    // Seed the accent from the workspace brand as a FALLBACK only: set it via
    // an inline property with lowest priority so a host stylesheet rule on
    // .oh-root still overrides it.
    if (board && board.accentColor) {
      root.style.setProperty("--oh-accent", board.accentColor);
      // Pick readable ink for the accent (simple luminance test).
      root.style.setProperty("--oh-accent-ink", accentInk(board.accentColor));
    }
    // An explicit data-accent on the script tag wins over the workspace brand.
    if (/^#[0-9a-f]{6}$/i.test(accentAttr)) {
      root.style.setProperty("--oh-accent", accentAttr);
      root.style.setProperty("--oh-accent-ink", accentInk(accentAttr));
    }
  }

  function accentInk(hex) {
    var m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
    if (!m) return "#ffffff";
    var n = parseInt(m[1], 16);
    var r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    var lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return lum > 0.6 ? "#111827" : "#ffffff";
  }

  var ALLOWED_RESUME = {
    "application/pdf": 1,
    "application/msword": 1,
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": 1,
    "text/plain": 1,
    "application/json": 1
  };
  var RESUME_EXT = {
    pdf: "application/pdf",
    doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    txt: "text/plain",
    json: "application/json"
  };
  function resolveResumeType(file) {
    if (file.type && ALLOWED_RESUME[file.type]) return file.type;
    if (!file.type && file.name) {
      var ext = String(file.name).toLowerCase().split(".").pop();
      return RESUME_EXT[ext] || "";
    }
    return "";
  }

  function render(container, jobs, board) {
    container.innerHTML = "";
    var root = el("div", "oh-root");
    applyTheme(root, board);
    if (UI_LANG) root.lang = UI_LANG;

    var controls = el("div", "oh-controls");
    var search = el("input", "oh-input");
    search.placeholder = T("searchJobs", "Search jobs");
    var deptSelect = el("select", "oh-select");
    deptSelect.appendChild(new Option(T("allDepartments", "All departments"), ""));
    var depts = {};
    jobs.forEach(function (j) { if (j.department) depts[j.department] = 1; });
    Object.keys(depts).sort().forEach(function (d) { deptSelect.appendChild(new Option(d, d)); });
    controls.appendChild(search);
    if (Object.keys(depts).length) controls.appendChild(deptSelect);
    if (departmentPref && depts[departmentPref]) deptSelect.value = departmentPref;
    root.appendChild(controls);

    var list = el("div", "oh-list");
    root.appendChild(list);
    container.appendChild(root);

    function draw() {
      var q = search.value.toLowerCase();
      var dept = deptSelect.value;
      list.innerHTML = "";
      var shown = jobs.filter(function (j) {
        if (dept && j.department !== dept) return false;
        if (q && (j.title + " " + (j.location || "")).toLowerCase().indexOf(q) === -1) return false;
        return true;
      });
      if (maxRoles) shown = shown.slice(0, maxRoles);
      if (!shown.length) { list.appendChild(el("div", "oh-empty", T("noOpenRoles", "No open roles right now."))); return; }
      shown.forEach(function (job) {
        var card = el("div", "oh-card");
        var info = el("div");
        info.appendChild(el("h3", null, job.title));
        var bits = [];
        if (job.department) bits.push(job.department);
        if (job.location) bits.push(job.location);
        var workplace = T(job.workplaceType, WORKPLACE_LABELS[job.workplaceType] || job.workplaceType);
        if (workplace && (!job.location || job.location.toLowerCase().indexOf(workplace.toLowerCase()) === -1)) {
          bits.push(workplace);
        }
        info.appendChild(el("div", "oh-meta", bits.join(" · ")));
        var btn;
        if (inlineApply) {
          btn = el("button", "oh-btn", T("apply", "Apply"));
          btn.type = "button";
          btn.onclick = function () { openApply(container, job, board, jobs); };
        } else {
          btn = el("a", "oh-btn", T("viewJob", "View job"));
          btn.href = job.hostedJobUrl || job.hostedApplyUrl || "#";
          btn.target = "_blank";
          btn.rel = "noopener noreferrer";
        }
        card.appendChild(info);
        card.appendChild(btn);
        list.appendChild(card);
      });
    }
    search.oninput = draw;
    deptSelect.onchange = draw;
    draw();
  }

  // Workplace values read as words (in the site language when known), and are
  // left out when the location already says them ("Remote (Europe)").
  var WORKPLACE_LABELS = { remote: "Remote", hybrid: "Hybrid", onsite: "On-site" };

  function field(labelText, input, required) {
    var wrap = el("div", "oh-field");
    var label = el("label", null, labelText);
    if (required) label.appendChild(el("span", "oh-req", "*"));
    wrap.appendChild(label);
    wrap.appendChild(input);
    var err = el("div", "oh-fielderr");
    err.setAttribute("role", "alert");
    err.hidden = true;
    wrap.appendChild(err);
    wrap.setAttribute("data-err", "1");
    return wrap;
  }

  // Details of a refused submission, shown under the field they belong to.
  // The API answers 422 with { error: { details: { fieldOrQuestionId: [msg] } } }.
  function showErrors(form, registry, details) {
    var first = null;
    Object.keys(registry).forEach(function (key) {
      var wrap = registry[key];
      var err = wrap.querySelector(".oh-fielderr");
      if (err) { err.hidden = true; err.textContent = ""; }
    });
    if (!details || typeof details !== "object") return false;
    var shown = false;
    Object.keys(details).forEach(function (key) {
      var wrap = registry[key];
      var messages = details[key];
      if (!wrap || !messages) return;
      var err = wrap.querySelector(".oh-fielderr");
      if (!err) return;
      err.textContent = Array.isArray(messages) ? messages.join(" ") : String(messages);
      err.hidden = false;
      shown = true;
      if (!first) first = wrap;
    });
    if (first && first.scrollIntoView) first.scrollIntoView({ block: "center", behavior: "smooth" });
    return shown;
  }

  // Load the active provider's CAPTCHA script once and resolve with the vendor
  // global (window.turnstile / grecaptcha / hcaptcha) when ready. The embed
  // renders the apply form on the host's page, so the challenge MUST run here
  // or the public intake endpoint rejects the submit. All three expose the same
  // explicit-render API: .render(box, { sitekey, callback, 'expired-callback',
  // 'error-callback' }).
  var CAPTCHA_SCRIPTS = {
    turnstile: {
      src: "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit",
      global: "turnstile",
    },
    recaptcha: {
      src: "https://www.google.com/recaptcha/api.js?render=explicit",
      global: "grecaptcha",
    },
    hcaptcha: {
      src: "https://js.hcaptcha.com/1/api.js?render=explicit",
      global: "hcaptcha",
    },
  };
  var captchaReady = null;
  function loadCaptcha(provider) {
    var spec = CAPTCHA_SCRIPTS[provider];
    if (!spec) return Promise.resolve(null);
    if (captchaReady) return captchaReady;
    captchaReady = new Promise(function (resolve) {
      if (window[spec.global]) { resolve(window[spec.global]); return; }
      var s = document.createElement("script");
      s.src = spec.src;
      s.async = true;
      s.defer = true;
      s.onload = function () { resolve(window[spec.global] || null); };
      s.onerror = function () { resolve(null); };
      document.head.appendChild(s);
    });
    return captchaReady;
  }

  function openApply(container, job, board, allJobs) {
    container.innerHTML = "";
    var root = el("div", "oh-root");
    applyTheme(root, board);
    if (UI_LANG) root.lang = UI_LANG;
    if (allJobs) {
      var back = el("button", "oh-back", "← " + T("backToJobs", "Back to all jobs"));
      back.onclick = function () { render(container, allJobs, board); };
      root.appendChild(back);
    }
    root.appendChild(el("h3", null, T("applyTitle", "Apply — {title}", job.title)));

    var form = el("form");
    // Field wrappers by the key the API reports errors under.
    var registry = {};
    var first = el("input", "oh-input"); first.required = true; first.autocomplete = "given-name";
    var last = el("input", "oh-input"); last.required = true; last.autocomplete = "family-name";
    var email = el("input", "oh-input"); email.type = "email"; email.required = true; email.autocomplete = "email";
    function register(key, wrap) { registry[key] = wrap; return wrap; }
    form.appendChild(register("firstName", field(T("firstName", "First name"), first, true)));
    form.appendChild(register("lastName", field(T("lastName", "Last name"), last, true)));
    form.appendChild(register("email", field(T("email", "Email"), email, true)));

    // Honeypot: hidden from people, filled by naive bots; the API rejects it.
    var hpWrap = el("div");
    hpWrap.setAttribute("aria-hidden", "true");
    hpWrap.style.cssText = "position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden";
    var hp = el("input");
    hp.type = "text"; hp.name = "_hp"; hp.tabIndex = -1; hp.autocomplete = "off";
    hpWrap.appendChild(hp);
    form.appendChild(hpWrap);

    // Config-driven optional fields. Populated once the job detail resolves.
    var extra = { phone: null, address: null, headline: null, coverLetter: null,
                  linkedinUrl: null, githubUrl: null, websiteUrl: null };
    var resume = null;
    var questionInputs = [];
    var captchaToken = null;
    var captchaApi = null;
    var captchaWidgetId = null;
    var consentInput = null;

    var submitWrap = el("div");
    var submit = el("button", "oh-btn", T("submitApplication", "Submit application"));
    submit.type = "submit";
    submitWrap.appendChild(submit);
    var hosted = el("a", "oh-btn secondary", T("openHostedForm", "Open hosted form"));
    hosted.href = job.hostedApplyUrl;
    hosted.target = "_blank";
    hosted.rel = "noopener noreferrer";
    hosted.style.marginLeft = "8px";
    submitWrap.appendChild(hosted);

    var captchaBox = el("div", "oh-turnstile");
    form.appendChild(captchaBox);
    form.appendChild(submitWrap);

    var status = el("div", "oh-note");
    status.setAttribute("role", "status");
    form.appendChild(status);

    // Build config-aware fields from the job detail, inserted before submit.
    function textInput(type) {
      var i = el(type === "textarea" ? "textarea" : "input", "oh-input");
      if (type === "url") i.type = "url";
      return i;
    }
    function addField(key, labelText, cfg, type) {
      if (!cfg || cfg.visibility === "disabled") return;
      var required = cfg.visibility === "required";
      var input = textInput(type);
      if (required) input.required = true;
      extra[key] = input;
      form.insertBefore(register(key, field(labelText, input, required)), captchaBox);
    }

    // Consent: a box to tick when the workspace has legal pages, otherwise the
    // minimal notice that applying implies. Same text as the hosted form.
    function addConsent(text, needsBox) {
      var wrap = el("div", "oh-field oh-consent");
      if (needsBox) {
        var label = el("label");
        consentInput = el("input");
        consentInput.type = "checkbox";
        consentInput.required = true;
        label.appendChild(consentInput);
        label.appendChild(document.createTextNode(text));
        wrap.appendChild(label);
      } else {
        wrap.appendChild(el("div", "oh-hint", text));
      }
      form.insertBefore(wrap, captchaBox);
    }

    // The widget collects the basics. A role that REQUIRES something it cannot
    // collect (education history, work experience, a photo) is applied to on the
    // hosted form, so the candidate is never stuck on a form that cannot pass.
    function fallBackToHostedForm() {
      form.innerHTML = "";
      form.appendChild(el("p", "oh-note", T("needsHostedForm", "This role asks for more details than this form can collect. Apply on the hosted form instead.")));
      var link = el("a", "oh-btn", T("openHostedForm", "Open hosted form"));
      link.href = job.hostedApplyUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      form.appendChild(link);
    }

    // A question as the right control for its type.
    function addQuestion(qn) {
      if (qn.type === "info") {
        var note = el("div", "oh-info", qn.description || qn.label);
        if (qn.description && qn.label) {
          var title = el("strong", null, qn.label);
          note.insertBefore(title, note.firstChild);
          title.after(document.createElement("br"));
        }
        form.insertBefore(note, captchaBox);
        return;
      }
      if (qn.type === "select") {
        var select = el("select", "oh-select");
        select.appendChild(new Option(T("select", "Select…"), ""));
        (qn.options || []).forEach(function (option) { select.appendChild(new Option(option, option)); });
        if (qn.required) select.required = true;
        questionInputs.push({ id: qn.id, read: function () { return select.value; } });
        form.insertBefore(register(qn.id, field(qn.label, select, qn.required)), captchaBox);
        return;
      }
      if (qn.type === "consent") {
        var box = el("input");
        box.type = "checkbox";
        if (qn.required) box.required = true;
        var line = el("label");
        line.appendChild(box);
        line.appendChild(document.createTextNode(qn.description || qn.label));
        var wrap = el("div", "oh-field oh-consent");
        if (qn.description && qn.label) wrap.appendChild(el("div", null, qn.label));
        wrap.appendChild(line);
        var err = el("div", "oh-fielderr");
        err.setAttribute("role", "alert");
        err.hidden = true;
        wrap.appendChild(err);
        register(qn.id, wrap);
        questionInputs.push({ id: qn.id, read: function () { return box.checked ? "agree" : ""; } });
        form.insertBefore(wrap, captchaBox);
        return;
      }
      var input = textInput(qn.type === "textarea" ? "textarea" : (qn.type === "url" ? "url" : "text"));
      if (qn.required) input.required = true;
      if (qn.placeholder) input.placeholder = qn.placeholder;
      if (qn.minLength) input.minLength = qn.minLength;
      questionInputs.push({ id: qn.id, read: function () { return input.value; } });
      form.insertBefore(register(qn.id, field(qn.label, input, qn.required)), captchaBox);
    }

    fetch(api("/api/public/v1/jobs/" + encodeURIComponent(job.slug)))
      .then(function (r) { return r.json(); })
      .then(function (body) {
        var data = (body && body.data) || {};
        learnLanguage(data);
        var cfg = data.applicationConfig;
        if (cfg && cfg.sections) {
          var p = cfg.sections.personal || {};
          var pr = cfg.sections.profile || {};
          var d = cfg.sections.details || {};
          var needs = function (c) { return c && c.visibility === "required"; };
          if (needs(pr.education) || needs(pr.experience) || needs(p.photo)) {
            fallBackToHostedForm();
            return;
          }
          addField("phone", T("phone", "Phone"), p.phone, "text");
          addField("headline", T("headline", "Headline"), p.headline, "text");
          addField("address", T("location", "Location"), p.address, "text");
          // Resume upload
          if (pr.resume && pr.resume.visibility !== "disabled") {
            resume = el("input", "oh-input");
            resume.type = "file";
            resume.accept = ".pdf,.doc,.docx,.txt,.json";
            if (pr.resume.visibility === "required") resume.required = true;
            form.insertBefore(register("resumeKey", field(T("resume", "Resume"), resume, pr.resume.visibility === "required")), captchaBox);
          }
          addField("linkedinUrl", "LinkedIn", pr.linkedinUrl, "url");
          addField("githubUrl", "GitHub", pr.githubUrl, "url");
          addField("websiteUrl", T("website", "Website"), pr.websiteUrl, "url");
          addField("coverLetter", T("coverLetter", "Cover letter"), d.coverLetter, "textarea");
        } else {
          // No config → fall back to a resume field so the form is still useful.
          resume = el("input", "oh-input");
          resume.type = "file";
          resume.accept = ".pdf,.doc,.docx,.txt,.json";
          form.insertBefore(register("resumeKey", field(T("resume", "Resume"), resume, false)), captchaBox);
        }

        ((cfg && cfg.questions) || []).forEach(addQuestion);

        // Keep the embed aligned with the hosted form. The public job endpoint
        // exposes this non-sensitive policy configuration inside applicationConfig.
        if (cfg) {
          addConsent(
            cfg.consentText || T("consentDefault", "By applying you agree that this company will process your application data to evaluate you for this role."),
            cfg.legalConfigured === true
          );
        }

        // Render the active CAPTCHA provider if the workspace requires it.
        // Falls back to the legacy turnstileSiteKey field for older API shapes.
        var captchaProvider = data.captchaProvider || (data.turnstileSiteKey ? "turnstile" : null);
        var captchaSiteKey = data.captchaSiteKey || data.turnstileSiteKey;
        if (captchaProvider && captchaSiteKey) {
          submit.disabled = true;
          loadCaptcha(captchaProvider).then(function (cap) {
            if (!cap) { submit.disabled = false; return; }
            captchaApi = cap;
            captchaWidgetId = cap.render(captchaBox, {
              sitekey: captchaSiteKey,
              callback: function (token) { captchaToken = token; submit.disabled = false; },
              "expired-callback": function () { captchaToken = null; submit.disabled = true; },
              "error-callback": function () { captchaToken = null; submit.disabled = true; }
            });
          });
        }
      })
      .catch(function () {
        status.textContent = T("formLoadFailed", "Could not load the form. Use the hosted form instead.");
      });

    // A challenge token works once, so every refused submission starts a new one.
    function resetCaptcha() {
      if (!captchaApi) return;
      captchaToken = null;
      submit.disabled = true;
      try { captchaApi.reset(captchaWidgetId); } catch (e) { submit.disabled = false; }
    }

    form.onsubmit = function (e) {
      e.preventDefault();
      submit.disabled = true;
      status.textContent = T("submitting", "Submitting…");
      showErrors(form, registry, null);
      var answers = {};
      questionInputs.forEach(function (q) { answers[q.id] = q.read(); });
      var payload = {
        firstName: first.value, lastName: last.value, email: email.value,
        questionAnswers: answers,
        consentGiven: Boolean(consentInput && consentInput.checked),
        locale: navigator.language || ""
      };
      Object.keys(extra).forEach(function (k) {
        if (extra[k] && extra[k].value) payload[k] = extra[k].value;
      });
      if (captchaToken) payload.captchaToken = captchaToken;
      if (hp.value) payload._hp = hp.value;

      uploadResume(resume && resume.files && resume.files[0]).then(function (resumeFields) {
        if (resumeFields) Object.assign(payload, resumeFields);
        return fetch(api("/api/public/v1/jobs/" + encodeURIComponent(job.slug) + "/applications"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
      }).then(function (r) {
        return r.json().then(function (b) { return { ok: r.ok, body: b }; });
      }).then(function (res) {
        if (res.ok) {
          container.innerHTML = "";
          var done = el("div", "oh-root");
          applyTheme(done, board);
          done.appendChild(el("h3", null, T("applicationReceived", "Application received")));
          done.appendChild(el("p", null, T("thanksForApplying", "Thanks for applying to {title}.", job.title)));
          container.appendChild(done);
        } else {
          var err = (res.body && res.body.error) || {};
          var placed = showErrors(form, registry, err.details);
          status.textContent = placed
            ? T("checkFields", "Check the highlighted fields and try again.")
            : T("submitFailed", "Could not submit. Try the hosted form.");
          if (captchaApi) resetCaptcha(); else submit.disabled = false;
        }
      }).catch(function (error) {
        status.textContent = error && error.message === "Unsupported file type"
          ? T("unsupportedResume", "Upload a PDF, DOC, DOCX, TXT or JSON resume.")
          : T("networkError", "Network error. Try the hosted form.");
        if (captchaApi) resetCaptcha(); else submit.disabled = false;
      });
    };

    function uploadResume(file) {
      if (!file) return Promise.resolve(null);
      var contentType = resolveResumeType(file);
      if (!contentType) {
        return Promise.reject(new Error("Unsupported file type"));
      }
      return fetch(api("/api/public/v1/resume/presign"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: file.name, contentType: contentType, contentLength: file.size })
      }).then(function (r) { return r.json(); }).then(function (b) {
        var d = b && b.data;
        if (!d || !d.uploadUrl) throw new Error("presign failed");
        return fetch(d.uploadUrl, { method: "PUT", headers: { "Content-Type": contentType }, body: file })
          .then(function () {
            return {
              resumeUrl: d.fileUrl, resumeKey: d.key, resumeFileName: file.name,
              resumeFileType: contentType, resumeFileSize: file.size
            };
          });
      });
    }

    root.appendChild(form);
    container.appendChild(root);
  }

  function boot() {
    var container = document.getElementById(containerId);
    if (!container) return;
    injectStyles();
    // data-pk is optional: without it the public API serves this instance's
    // own workspace.

    // Single-job mode: deep-link to hosted job details (overview), never the
    // apply form directly — candidates should land on the real job page.
    if (singleJobSlug) {
      container.appendChild(el("div", "oh-empty", "Loading…"));
      fetch(api("/api/public/v1/jobs/" + encodeURIComponent(singleJobSlug)))
        .then(function (r) { return r.json(); })
        .then(function (body) {
          var job = body && body.data && body.data.job;
          if (!job) throw new Error("not found");
          learnLanguage(body.data);
          var href = job.hostedJobUrl || job.hostedApplyUrl;
          container.innerHTML = "";
          if (inlineApply) {
            openApply(container, job, null, null);
          } else if (href) {
            var root = el("div", "oh-root");
            root.lang = UI_LANG;
            root.appendChild(el("h3", null, job.title || T("openRole", "Open role")));
            var link = el("a", "oh-btn", T("viewJobDetails", "View job details"));
            link.href = href;
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            root.appendChild(link);
            container.appendChild(root);
          } else {
            openApply(container, job, null, null);
          }
        })
        .catch(function () {
          container.innerHTML = "";
          container.appendChild(el("div", "oh-error", "Could not load this job."));
        });
      return;
    }

    container.appendChild(el("div", "oh-empty", "Loading open roles…"));
    fetch(api("/api/public/v1/jobs"))
      .then(function (r) { return r.json(); })
      .then(function (body) {
        var jobs = (body && body.data && body.data.jobs) || [];
        var board = (body && body.data && body.data.board) || null;
        learnLanguage(body && body.data);
        render(container, jobs, board);
      })
      .catch(function () {
        container.innerHTML = "";
        container.appendChild(el("div", "oh-error", "Could not load jobs."));
      });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
`;

export const GET = withApi(async (request) => {
  await enforceRateLimit(`public:embed-widget:${clientIp(request)}`, {
    limit: 120,
    windowMs: 60_000,
  });

  return new Response(WIDGET, {
    headers: {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "public, max-age=300, s-maxage=3600",
      "Access-Control-Allow-Origin": "*",
    },
  });
}, { cors: true });
