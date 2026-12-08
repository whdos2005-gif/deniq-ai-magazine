import { canSubmitLive } from "./readiness.js";
import { normalizePhone, formatPhone } from "./phone.js";
export { canSubmitLive } from "./readiness.js";

const SUBMISSION_ID_KEY = "deniq.magazine.submissionId.v1";

export const SURVEY_SCHEMA_VERSION = "deniq-magazine-survey/v1";
export const TERMINAL_EXPERIENCE_VALUES = Object.freeze(["oneday", "self", "none"]);
export const CLAUDE_PLAN_VALUES = Object.freeze(["none", "pro", "max", "unsure"]);
export const MAGAZINE_TOPIC_MAX_LENGTH = 300;

const DEFAULT_TERMINAL_EXPERIENCE_OPTIONS = Object.freeze([
  { value: "oneday", label: "원데이클래스를 들었어요" },
  { value: "self", label: "혼자 해 봤어요" },
  { value: "none", label: "아직 없어요" },
]);
const DEFAULT_CLAUDE_PLAN_OPTIONS = Object.freeze([
  { value: "none", label: "없음" },
  { value: "pro", label: "Pro" },
  { value: "max", label: "Max" },
  { value: "unsure", label: "잘 모르겠어요" },
]);

export const SESSION_IDS = Object.freeze(["2026-12-13", "2026-12-20", "2026-12-27"]);
export const SURVEY_FIELDS = ["sessionId", "name", "age", "occupation", "terminalExperience", "claudePlan", "magazineTopic"];
export const OPTIONAL_FIELDS = Object.freeze(["magazineTopic"]);
const TOTAL_STEPS = SURVEY_FIELDS.length;
const pad = (value) => String(value).padStart(2, "0");

export function sessionTimeLabel(session = {}) {
  const start = String(session.startAt ?? "").slice(11, 16);
  const end = String(session.endAt ?? "").slice(11, 16);
  return start && end ? `${start}–${end}` : "";
}

export function sessionLabel(session) {
  if (!session) return "";
  return [session.label, sessionTimeLabel(session)].filter(Boolean).join(" · ");
}

export function normalizedSurveyResponse(values) {
  return {
    surveyVersion: SURVEY_SCHEMA_VERSION,
    sessionId: String(values.sessionId ?? ""),
    name: String(values.name ?? "").trim(),
    phone: normalizePhone(values.phone),
    age: Number(values.age),
    occupation: String(values.occupation ?? "").trim(),
    terminalExperience: String(values.terminalExperience ?? ""),
    claudePlan: String(values.claudePlan ?? ""),
    magazineTopic: typeof values.magazineTopic === "string" ? values.magazineTopic.trim() : "",
    consent: values.consent === true,
  };
}

export function validateSurvey(values, sessionIds = SESSION_IDS) {
  const normalized = normalizedSurveyResponse(values);
  const fieldErrors = {};
  if (!sessionIds.includes(normalized.sessionId)) fieldErrors.sessionId = "참여할 수업 회차를 선택해 주세요.";
  if (normalized.name.length < 1 || normalized.name.length > 50) {
    fieldErrors.name = "이름은 1~50자로 입력해 주세요.";
  }
  if (!normalized.phone) {
    fieldErrors.phone = "안내 문자를 받을 휴대폰 번호를 확인해 주세요.";
  }
  if (!Number.isInteger(normalized.age) || normalized.age < 1 || normalized.age > 120) {
    fieldErrors.age = "나이는 1~120 사이의 숫자로 입력해 주세요.";
  }
  if (normalized.occupation.length < 1 || normalized.occupation.length > 80) {
    fieldErrors.occupation = "현재 하는 일은 1~80자로 입력해 주세요.";
  }
  if (!TERMINAL_EXPERIENCE_VALUES.includes(normalized.terminalExperience)) {
    fieldErrors.terminalExperience = "터미널 경험을 하나 선택해 주세요.";
  }
  if (!CLAUDE_PLAN_VALUES.includes(normalized.claudePlan)) {
    fieldErrors.claudePlan = "지금 쓰는 Claude 요금제를 하나 선택해 주세요.";
  }
  if (values.magazineTopic !== undefined && typeof values.magazineTopic !== "string") {
    fieldErrors.magazineTopic = "매거진 주제는 글자로 입력해 주세요.";
  } else if (normalized.magazineTopic.length > MAGAZINE_TOPIC_MAX_LENGTH) {
    fieldErrors.magazineTopic = "매거진 주제는 300자 이하로 입력해 주세요.";
  }
  if (!normalized.consent) {
    fieldErrors.consent = "개인정보 수집·이용 안내에 동의해야 제출할 수 있습니다.";
  }
  return fieldErrors;
}

export function responseFingerprint(values) {
  return JSON.stringify(normalizedSurveyResponse(values));
}

export function optionLabel(options, value) {
  return options.find((option) => option.value === value)?.label ?? value;
}

function escapeHTML(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function createSubmissionId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (character) => {
    const random = Math.floor(Math.random() * 16);
    const value = character === "x" ? random : (random & 0x3) | 0x8;
    return value.toString(16);
  });
}

function safeSessionGet() {
  try { return sessionStorage.getItem(SUBMISSION_ID_KEY); } catch { return null; }
}

function safeSessionSet(value) {
  try { sessionStorage.setItem(SUBMISSION_ID_KEY, value); } catch { /* In-memory retry still works. */ }
}

function safeSessionRemove() {
  try { sessionStorage.removeItem(SUBMISSION_ID_KEY); } catch { /* Nothing to clear. */ }
}

class SurveyApp {
  constructor(root, actions, liveStatus) {
    this.root = root;
    this.actions = actions;
    this.liveStatus = liveStatus;
    this.course = null;
    this.step = -1;
    this.values = {
      surveyVersion: SURVEY_SCHEMA_VERSION,
      sessionId: "",
      name: "",
      phone: "",
      age: "",
      occupation: "",
      terminalExperience: "",
      claudePlan: "",
      magazineTopic: "",
      consent: false,
    };
    this.submissionId = safeSessionGet();
    this.lastAttemptFingerprint = null;
    this.result = null;
  }

  async init() {
    try {
      const response = await fetch("./course.json", { cache: "no-store" });
      if (!response.ok) throw new Error("course.json을 불러오지 못했습니다.");
      this.course = await response.json();
      document.title = `${this.course.title} · 사전 질문지`;
      this.renderIntro();
    } catch (error) {
      console.error("Survey configuration unavailable", error);
      this.renderConfigError();
    }
  }

  sessionIds() {
    return this.course.operations.sessions.map((session) => session.id);
  }

  selectedSession() {
    return this.course.operations.sessions.find((session) => session.id === this.values.sessionId);
  }

  renderIntro() {
    this.step = -1;
    this.setPreviewBadge(false);
    this.setProgress(false);
    this.actions.hidden = true;
    this.root.innerHTML = `
      <section class="intro-screen" aria-labelledby="intro-title">
        <span class="intro-index" aria-hidden="true">${pad(TOTAL_STEPS)}</span>
        <p class="eyebrow">${canSubmitLive(this.course) ? "PRE-CLASS QUESTIONS" : "REVIEW PREVIEW"}</p>
        <h1 class="intro-title" id="intro-title">${escapeHTML(this.course.survey.title)}</h1>
        <p class="intro-manifesto"><strong>${escapeHTML(this.course.slogan)}.</strong><br>${escapeHTML(this.course.survey.intro)}</p>
        <div class="intro-facts" aria-label="질문지 안내">
          <span><b>${pad(TOTAL_STEPS)}</b>QUESTIONS</span><span><b>03</b>MINUTES</span><span><b>${pad(this.course.operations.sessions.length)}</b>CLASS</span>
        </div>
        <p class="intro-copy">입금 전에 사전 질문지를 반드시 작성해주세요. 실명과 안내 문자를 받을 휴대폰 번호가 필요합니다.</p>
        <p class="privacy-copy">질문지 제출 → 완료 화면의 계좌로 입금 → 입금 확인 후 안내 문자</p>
        <button class="intro-start" type="button" data-start><span>참여 회차 선택하기</span><b aria-hidden="true">→</b></button>
        <p class="intro-foot">BEGIN · ASK · JUDGE · REVISE · APPLY</p>
      </section>`;
    this.root.querySelector("[data-start]").addEventListener("click", () => {
      this.step = 0;
      this.renderQuestion();
    });
    this.focusScreen();
  }

  renderQuestion() {
    const renderers = [
      () => this.renderSessionQuestion(),
      () => this.renderContactQuestion(),
      () => this.renderAgeQuestion(),
      () => this.renderTextQuestion("occupation", "지금 어떤 일을 하고 있나요?", "현재 역할을 가장 잘 나타내는 말로 적어주세요.", "예: 브랜드 디자이너, 마케팅 담당자, 외식업 경영자", 80),
      () => this.renderTerminalQuestion(),
      () => this.renderPlanQuestion(),
      () => this.renderTopicQuestion(),
    ];
    this.setPreviewBadge(false);
    this.setProgress(true);
    this.root.innerHTML = renderers[this.step]();
    this.bindQuestionInput();
    this.renderQuestionActions();
    this.focusScreen();
  }

  questionShell(title, help, body, { optional = false } = {}) {
    return `
      <section class="question-screen" aria-labelledby="question-title">
        <span class="question-index" aria-hidden="true">${pad(this.step + 1)}</span>
        <p class="eyebrow">QUESTION ${pad(this.step + 1)}</p>
        <p class="section-label">${TOTAL_STEPS}개 중 ${this.step + 1}번째 · ${optional ? "선택" : "필수"}</p>
        <h1 class="question-title" id="question-title">${escapeHTML(title)}</h1>
        ${help ? `<p class="question-help">${escapeHTML(help)}</p>` : ""}
        <div class="answer-area">${body}</div>
      </section>`;
  }

  renderTextQuestion(field, title, help, placeholder, maxlength) {
    const value = escapeHTML(this.values[field]);
    return this.questionShell(title, help, `
      <label class="field-label" for="${field}">${title}</label>
      <input id="${field}" name="${field}" type="text" value="${value}" maxlength="${maxlength}" autocomplete="${field === "name" ? "name" : "organization-title"}" placeholder="${escapeHTML(placeholder)}">
      <div class="field-meta"><span data-count>${String(this.values[field]).length} / ${maxlength}</span></div>
      <p class="field-error" id="${field}-error" data-error hidden></p>`);
  }

  renderContactQuestion() {
    return this.questionShell("신청자 정보를 알려주세요.", "입금 확인과 수업 안내 문자에 사용할 정보입니다.", `
      <label class="field-label" for="name">실명</label>
      <input id="name" name="name" type="text" value="${escapeHTML(this.values.name)}" maxlength="50" autocomplete="name" placeholder="입금자명과 같은 실명" required>
      <label class="field-label" for="phone">휴대폰 번호</label>
      <input id="phone" name="phone" type="tel" inputmode="tel" value="${escapeHTML(this.values.phone)}" maxlength="30" autocomplete="tel" placeholder="010-1234-5678" required>
      <p class="contact-help">입금이 확인되면 이 번호로 안내 문자를 보내드립니다.</p>
      <p class="field-error" id="contact-error" data-error hidden></p>`);
  }

  renderSessionQuestion() {
    const sessions = this.course.operations.sessions;
    const choices = sessions.map((session, index) => this.optionHTML({
      type: "radio", name: "sessionId", value: session.id,
      label: sessionLabel(session), checked: this.values.sessionId === session.id, index,
    })).join("");
    return this.questionShell("언제 참여하시나요?", "참여할 회차 한 개를 선택해주세요.",
      '<fieldset class="option-list session-options"><legend class="sr-only">참여 회차</legend>' + choices + '</fieldset><p class="field-error" id="sessionId-error" data-error hidden></p>');
  }

  renderAgeQuestion() {
    return this.questionShell("나이를 알려주세요.", "수업 설명의 난이도와 예시를 준비하는 데 참고합니다.", `
      <label class="field-label" for="age">나이</label>
      <input id="age" name="age" type="number" value="${escapeHTML(this.values.age)}" min="1" max="120" step="1" inputmode="numeric" autocomplete="off" placeholder="예: 31">
      <p class="field-error" id="age-error" data-error hidden></p>`);
  }

  configuredOptions(configKey, fallback, allowedValues) {
    const configured = this.course?.survey?.[configKey];
    if (!Array.isArray(configured)) return fallback;
    const byValue = new Map(configured
      .filter((option) => option && allowedValues.includes(option.value) && typeof option.label === "string")
      .map((option) => [option.value, { value: option.value, label: option.label }]));
    return fallback.map((option) => byValue.get(option.value) ?? option);
  }

  terminalOptions() {
    return this.configuredOptions("terminalExperienceOptions", DEFAULT_TERMINAL_EXPERIENCE_OPTIONS, TERMINAL_EXPERIENCE_VALUES);
  }

  planOptions() {
    return this.configuredOptions("claudePlanOptions", DEFAULT_CLAUDE_PLAN_OPTIONS, CLAUDE_PLAN_VALUES);
  }

  choiceList(field, legend, options) {
    return `<fieldset class="option-list"><legend class="sr-only">${escapeHTML(legend)}</legend>${options.map((option, index) => this.optionHTML({
      type: "radio",
      name: field,
      value: option.value,
      label: option.label,
      checked: this.values[field] === option.value,
      index,
    })).join("")}</fieldset>`;
  }

  renderTerminalQuestion() {
    const survey = this.course.survey;
    const title = survey.terminalExperienceTitle || "터미널에서 AI로 작업해 본 경험";
    const notice = survey.terminalExperienceNoneNotice || "";
    return this.questionShell(title, "하나를 선택해주세요.", `
      ${this.choiceList("terminalExperience", title, this.terminalOptions())}
      ${notice ? `<p class="contact-help" data-terminal-notice role="note" ${this.values.terminalExperience === "none" ? "" : "hidden"}>${escapeHTML(notice)}</p>` : ""}
      <p class="field-error" id="terminalExperience-error" data-error hidden></p>`);
  }

  renderPlanQuestion() {
    const survey = this.course.survey;
    const title = survey.claudePlanTitle || "지금 쓰는 Claude 요금제";
    const notice = survey.claudePlanNotice || "";
    return this.questionShell(title, "하나를 선택해주세요.", `
      ${this.choiceList("claudePlan", title, this.planOptions())}
      ${notice ? `<p class="contact-help" data-plan-notice>${escapeHTML(notice)}</p>` : ""}
      <p class="field-error" id="claudePlan-error" data-error hidden></p>`);
  }

  renderTopicQuestion() {
    const title = this.course.survey.magazineTopicTitle || "만들고 싶은 매거진 주제";
    return this.questionShell(title, "", `
      <label class="field-label" for="magazineTopic">${escapeHTML(title)}</label>
      <textarea id="magazineTopic" name="magazineTopic" maxlength="${MAGAZINE_TOPIC_MAX_LENGTH}">${escapeHTML(this.values.magazineTopic)}</textarea>
      <p class="char-count"><span data-topic-count>${this.values.magazineTopic.length}</span> / ${MAGAZINE_TOPIC_MAX_LENGTH}</p>
      <p class="field-error" id="magazineTopic-error" data-error hidden></p>`, { optional: true });
  }

  optionHTML({ type, name, value, label, checked, disabled = false, index }) {
    return `<label class="option${checked ? " selected" : ""}${disabled ? " is-locked" : ""}">
      <input type="${type}" name="${name}" value="${escapeHTML(value)}" ${checked ? "checked" : ""} ${disabled ? "disabled" : ""}>
      <span class="option-index">${pad(index + 1)}</span>
      <span class="option-label">${escapeHTML(label)}</span>
      <span class="option-check" aria-hidden="true">✓</span>
    </label>`;
  }

  bindQuestionInput() {
    this.root.querySelectorAll('input[type="radio"]').forEach((input) => input.addEventListener("change", (event) => {
      this.updateValue(event.target.name, event.target.value);
      this.updateOptionStyles();
      const terminalNotice = this.root.querySelector("[data-terminal-notice]");
      if (terminalNotice) terminalNotice.hidden = this.values.terminalExperience !== "none";
      this.clearVisibleError();
    }));
    this.root.querySelectorAll('input[name="name"], input[name="age"], input[name="occupation"], input[name="phone"]').forEach((textInput) => {
      textInput.addEventListener("input", (event) => {
        this.updateValue(event.target.name, event.target.value);
        const counter = this.root.querySelector("[data-count]");
        if (counter) counter.textContent = `${event.target.value.length} / ${event.target.maxLength}`;
        this.clearVisibleError();
      });
    });
    const topic = this.root.querySelector("#magazineTopic");
    if (topic) {
      topic.addEventListener("input", (event) => {
        this.updateValue("magazineTopic", event.target.value);
        this.root.querySelector("[data-topic-count]").textContent = event.target.value.length;
        this.clearVisibleError();
      });
    }
  }

  updateValue(field, value) {
    this.values[field] = value;
    // Keep the same ID after a lost response. Changed content must return CONFLICT, never create a silent duplicate.
  }

  updateOptionStyles() {
    this.root.querySelectorAll(".option").forEach((label) => {
      label.classList.toggle("selected", label.querySelector("input").checked);
    });
  }

  renderQuestionActions() {
    this.actions.hidden = false;
    this.actions.className = "actions";
    this.actions.innerHTML = `<button type="button" data-back>이전</button><button class="primary" type="button" data-next>${this.step === TOTAL_STEPS - 1 ? "내용 확인" : "다음"}</button>`;
    this.actions.querySelector("[data-back]").addEventListener("click", () => {
      if (this.step === 0) return this.renderIntro();
      this.step -= 1;
      this.renderQuestion();
    });
    this.actions.querySelector("[data-next]").addEventListener("click", () => this.next());
  }

  next() {
    const stepField = SURVEY_FIELDS[this.step];
    const errors = validateSurvey({ ...this.values, consent: true }, this.sessionIds());
    const message = stepField === "name" ? errors.name ?? errors.phone : errors[stepField];
    if (message) {
      const focusField = stepField === "name" && !errors.name ? "phone" : stepField;
      return this.showVisibleError(message, focusField);
    }
    if (this.step < TOTAL_STEPS - 1) {
      this.step += 1;
      this.renderQuestion();
    } else {
      this.step = TOTAL_STEPS;
      this.renderReview();
    }
  }

  renderReview() {
    this.setProgress(false);
    const normalized = normalizedSurveyResponse(this.values);
    const items = [
      ["참여 회차", sessionLabel(this.selectedSession()), 0],
      ["실명", normalized.name, 1],
      ["휴대폰 번호", formatPhone(this.values.phone), 1],
      ["나이", `${normalized.age}세`, 2],
      ["현재 하는 일", normalized.occupation, 3],
      ["터미널 경험", optionLabel(this.terminalOptions(), normalized.terminalExperience), 4],
      ["Claude 요금제", optionLabel(this.planOptions(), normalized.claudePlan), 5],
      ["매거진 주제", normalized.magazineTopic || "없음", 6],
    ];
    const privacy = this.course.privacy;
    const privacyConfirmed = privacy?.noticeStatus === "confirmed"
      && ["controller", "retention", "contact", "refusal"].every((key) => typeof privacy[key] === "string" && privacy[key].trim());
    const liveReady = canSubmitLive(this.course);
    this.setPreviewBadge(!liveReady, "미리보기 · 실제 접수되지 않습니다");
    this.root.innerHTML = `
      <section class="review-screen" aria-labelledby="review-title">
        <p class="eyebrow">REVIEW</p>
        <h1 id="review-title">입력한 내용을<br>확인해 주세요.</h1>
        <p class="review-intro">실명과 휴대폰 번호를 확인해주세요. 제출 후 입금 계좌를 안내합니다.</p>
        <div class="review-list">${items.map(([label, value, step], index) => `
          <article class="review-item">
            <div class="review-heading"><span>${pad(index + 1)}</span><h2>${escapeHTML(label)}</h2></div>
            <p>${escapeHTML(value)}</p><button class="text-button" type="button" data-edit="${step}">수정</button>
          </article>`).join("")}</div>
        <div class="consent-box">
          <label class="consent-label"><input type="checkbox" name="consent" ${this.values.consent ? "checked" : ""}><span>개인정보 수집·이용 안내를 확인했으며 수업 준비·입금 확인·안내 문자 발송을 위한 이용에 동의합니다.</span></label>
          <p class="privacy-note">수집 항목: ${escapeHTML(privacy.items)}<br>목적: ${escapeHTML(privacy.purpose)}<br>${escapeHTML(privacy.access || '')}<br>${privacyConfirmed ? `관리자: ${escapeHTML(privacy.controller)} · 보관 기간: ${escapeHTML(privacy.retention)} · 문의: ${escapeHTML(privacy.contact)}<br>${escapeHTML(privacy.refusal)}` : "개인정보 처리 안내가 아직 확정되지 않아 실제 접수할 수 없습니다."}</p>
          <p class="field-error" id="consent-error" data-error hidden></p>
        </div>
      </section>`;
    this.root.querySelectorAll("[data-edit]").forEach((button) => button.addEventListener("click", () => {
      this.step = Number(button.dataset.edit);
      this.renderQuestion();
    }));
    this.root.querySelector('[name="consent"]').addEventListener("change", (event) => {
      this.updateValue("consent", event.target.checked);
      this.clearVisibleError();
    });
    this.actions.hidden = false;
    this.actions.className = "actions";
    this.actions.innerHTML = `<button type="button" data-back>이전</button><button class="primary" type="submit">${liveReady ? "질문지 제출하기" : "저장 없이 검토 결과 보기"}</button>`;
    this.actions.querySelector("[data-back]").addEventListener("click", () => {
      this.step = TOTAL_STEPS - 1;
      this.renderQuestion();
    });
    this.focusScreen();
  }

  async submit() {
    if (this.step >= 0 && this.step < TOTAL_STEPS) return this.next();
    if (this.step !== TOTAL_STEPS) return;
    const errors = validateSurvey(this.values, this.sessionIds());
    if (Object.keys(errors).length) {
      if (errors.consent && Object.keys(errors).length === 1) return this.showVisibleError(errors.consent, "consent");
      const firstField = SURVEY_FIELDS.find((field) => errors[field] || (field === "name" && errors.phone));
      this.step = Math.max(0, SURVEY_FIELDS.indexOf(firstField));
      this.renderQuestion();
      const field = firstField === "name" && !errors.name ? "phone" : firstField;
      return this.showVisibleError(errors[firstField] ?? errors.phone, field);
    }

    if (!canSubmitLive(this.course)) {
      return this.renderResult({ type: "preview" });
    }

    const fingerprint = responseFingerprint(this.values);
    if (!this.submissionId) {
      this.submissionId = createSubmissionId();
      safeSessionSet(this.submissionId);
    }
    this.lastAttemptFingerprint = fingerprint;
    const payload = { ...normalizedSurveyResponse(this.values), submissionId: this.submissionId, website: document.querySelector('#website')?.value || "" };
    this.renderSubmitting();

    try {
      const response = await fetch(this.course.survey.endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(20000),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.ok) {
        if (data?.fieldErrors) Object.assign(errors, data.fieldErrors);
        throw new Error(data?.message || "질문지를 전송하지 못했습니다.");
      }
      if (!["ACCEPTED", "ALREADY_ACCEPTED"].includes(data.code)) throw new Error("알 수 없는 응답을 받았습니다.");
      if (data.submissionId !== this.submissionId || data.sessionId !== this.values.sessionId) throw new Error("접수 회차와 확인 번호가 일치하지 않습니다. 같은 내용으로 다시 시도해주세요.");
      safeSessionRemove();
      this.renderResult({ type: "success", code: data.code, submissionId: data.submissionId });
    } catch (error) {
      this.renderResult({ type: "error", message: error.name === "TimeoutError" ? "응답 확인이 늦어지고 있습니다. 내용을 바꾸지 말고 다시 시도해주세요. 같은 접수는 중복 저장하지 않습니다." : error.message || "잠시 후 다시 시도해 주세요." });
    }
  }

  renderSubmitting() {
    this.setPreviewBadge(false);
    this.setProgress(false);
    this.actions.hidden = true;
    this.root.innerHTML = `<section class="status-card" aria-labelledby="status-title"><p class="eyebrow">SENDING</p><div class="status-symbol" aria-hidden="true">···</div><h1 id="status-title">질문지를<br>전송하고 있습니다.</h1><p class="status-note">창을 닫지 말고 잠시 기다려 주세요.</p></section>`;
    this.announce("질문지를 전송하고 있습니다.");
    this.focusScreen();
  }

  renderResult(result) {
    this.result = result;
    this.step = TOTAL_STEPS + 1;
    this.setPreviewBadge(false);
    this.setProgress(false);
    const copy = {
      preview: {
        eyebrow: "REVIEW COMPLETE",
        symbol: "",
        title: "미리보기를<br>마쳤습니다.",
        note: "실제 접수되지 않았습니다. 입력한 내용은 서버로 전송하거나 저장하지 않았습니다.",
      },
      success: {
        eyebrow: result.code === "ALREADY_ACCEPTED" ? "ALREADY RECEIVED" : "RECEIVED",
        symbol: "✓",
        title: result.code === "ALREADY_ACCEPTED" ? "이미 접수된<br>질문지입니다." : "질문지를<br>접수했습니다.",
        note: escapeHTML((this.selectedSession()?.label || "") + " 회차의 사전 질문지를 접수했습니다. 아래 계좌로 수강료를 입금해주세요."),
      },
      error: {
        eyebrow: "TRY AGAIN",
        symbol: "!",
        title: "전송을<br>완료하지 못했습니다.",
        note: escapeHTML(result.message || "네트워크 상태를 확인한 뒤 다시 시도해 주세요."),
      },
    }[result.type];
    this.root.innerHTML = `
      <section class="status-card ${result.type}" aria-labelledby="status-title">
        <p class="eyebrow ${result.type === "error" || result.type === "preview" ? "warning" : ""}">${copy.eyebrow}</p>
        ${copy.symbol ? `<div class="status-symbol" aria-hidden="true">${copy.symbol}</div>` : ""}
        <h1 id="status-title">${copy.title}</h1>
        <p class="status-note">${copy.note}</p>
        ${result.type === "success" ? this.paymentInstructionsHTML() : ""}
      </section>`;
    if (result.type === "success") this.root.querySelector('[data-copy-account]')?.addEventListener('click', async () => {
      const status = this.root.querySelector('[data-copy-status]');
      try { await navigator.clipboard.writeText(this.course.operations.bankTransfer.account); status.textContent = '계좌번호를 복사했습니다.'; }
      catch { status.textContent = '계좌번호를 길게 누르거나 선택해 복사해주세요.'; }
    });
    this.actions.hidden = false;
    if (result.type === "error") {
      this.actions.className = "actions";
      this.actions.innerHTML = `<button type="button" data-edit>내용 수정</button><button class="primary" type="button" data-retry>다시 시도</button>`;
      this.actions.querySelector("[data-edit]").addEventListener("click", () => { this.step = TOTAL_STEPS; this.renderReview(); });
      this.actions.querySelector("[data-retry]").addEventListener("click", () => { this.step = TOTAL_STEPS; this.submit(); });
    } else {
      this.actions.className = "actions one";
      this.actions.innerHTML = `<button class="primary" type="button" data-home>수업 소개로 돌아가기</button>`;
      this.actions.querySelector("[data-home]").addEventListener("click", () => { window.location.href = "./index.html"; });
    }
    this.announce(result.type === "preview" ? "미리보기를 마쳤습니다. 실제 접수되지 않았습니다." : result.type === "success" ? "질문지를 접수했습니다." : "전송을 완료하지 못했습니다. 다시 시도할 수 있습니다.");
    this.focusScreen();
  }

  paymentInstructionsHTML() {
    const operations = this.course.operations, bank = operations.bankTransfer;
    if (!bank?.bank || !bank.account || !bank.holder) return '<p class="status-note">입금 계좌는 운영진에게 문의해주세요.</p>';
    const rows = [['수강료', Number(operations.priceKRW).toLocaleString('ko-KR')+'원'], ['은행', bank.bank], ['계좌번호', bank.account], ['예금주', bank.holder], ['입금자명', this.values.name]];
    return `<section class="transfer-card" aria-labelledby="transfer-title">
      <p class="eyebrow">NEXT · 입금 안내</p><h2 id="transfer-title">수강료를 입금해주세요</h2>
      <dl>${rows.map(([label,value])=>`<div><dt>${escapeHTML(label)}</dt><dd>${escapeHTML(value)}</dd></div>`).join('')}</dl>
      <button type="button" class="copy-account" data-copy-account>계좌번호 복사</button>
      <p class="copy-status" data-copy-status role="status"></p>
      <p>입금자명은 질문지에 적은 실명과 같게 해주세요.</p>
      <p class="transfer-next">입금 확인 후 <strong>${escapeHTML(formatPhone(this.values.phone))}</strong> 번호로 참가 확정과 상세 장소를 안내하는 문자를 보내드립니다.</p>
      <p class="transfer-note">운영진이 입금 내역을 확인한 뒤 순차적으로 안내합니다.</p>
    </section>`;
  }

  renderConfigError() {
    this.setPreviewBadge(false);
    this.setProgress(false);
    this.actions.hidden = false;
    this.actions.className = "actions one";
    this.root.innerHTML = `<section class="status-card error" aria-labelledby="status-title"><p class="eyebrow warning">CONFIGURATION ERROR</p><div class="status-symbol" aria-hidden="true">!</div><h1 id="status-title">질문지를<br>열 수 없습니다.</h1><p class="status-note">수업 정보를 불러오지 못했습니다. 잠시 후 페이지를 새로고침해 주세요.</p></section>`;
    this.actions.innerHTML = `<button class="primary" type="button" data-reload>새로고침</button>`;
    this.actions.querySelector("[data-reload]").addEventListener("click", () => window.location.reload());
    this.focusScreen();
  }

  setProgress(visible) {
    const region = document.querySelector("[data-progress-region]");
    region.hidden = !visible;
    if (!visible) return;
    const position = this.step + 1;
    const progress = region.querySelector(".progress");
    progress.setAttribute("aria-valuenow", position);
    progress.setAttribute("aria-valuetext", `${TOTAL_STEPS}개 중 ${position}번째 질문`);
    document.querySelector("[data-progress-bar]").style.width = `${position / TOTAL_STEPS * 100}%`;
    document.querySelector("[data-progress-label]").textContent = `${pad(position)} / ${pad(TOTAL_STEPS)}`;
  }

  setPreviewBadge(visible, message = "") {
    const badge = document.querySelector("[data-preview-badge]");
    badge.hidden = !visible;
    if (visible && message) badge.textContent = message;
  }

  showVisibleError(message, field) {
    const error = this.root.querySelector("[data-error]");
    if (!error) return;
    error.hidden = false;
    error.textContent = message;
    const input = field === "consent"
      ? this.root.querySelector('[name="consent"]')
      : this.root.querySelector(`[name="${field}"]`);
    input?.setAttribute("aria-invalid", "true");
    input?.setAttribute("aria-describedby", error.id);
    input?.focus();
    this.announce(message);
  }

  clearVisibleError() {
    const error = this.root.querySelector("[data-error]");
    if (error) { error.hidden = true; error.textContent = ""; }
    this.root.querySelectorAll('[aria-invalid="true"]').forEach((node) => node.removeAttribute("aria-invalid"));
  }

  focusScreen() {
    this.root.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  announce(message) {
    this.liveStatus.textContent = "";
    requestAnimationFrame(() => { this.liveStatus.textContent = message; });
  }
}

if (typeof document !== "undefined") {
  const form = document.querySelector("#survey-form");
  const app = new SurveyApp(
    document.querySelector("#survey-main"),
    document.querySelector("[data-actions]"),
    document.querySelector("[data-live-status]"),
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    app.submit();
  });
  app.init();
}
