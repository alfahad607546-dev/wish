function resolveCustomerTokenFromLocation(loc = window.location) {
  const pathMatch = /^\/customer\/([^/?#]+)(?:\/|$)/.exec(loc?.pathname || "");
  if (pathMatch) {
    try {
      return { urlToken: decodeURIComponent(pathMatch[1]), licenseId: null };
    } catch {
      return { urlToken: pathMatch[1], licenseId: null };
    }
  }
  const params = new URLSearchParams(loc?.search || "");
  const qToken = (params.get("token") || "").trim() || null;
  const qLicense = (params.get("license") || "").trim() || null;
  return { urlToken: qToken, licenseId: qLicense };
}

class CustomerVerifyController {
  constructor() {
    const target = resolveCustomerTokenFromLocation();
    this.urlToken = target.urlToken;
    this.licenseId = target.licenseId;
    this.cacheDom();
    this.bindEvents();
    this.verifyLinkOnLoad();
  }

  cacheDom() {
    this.modePill = document.getElementById("verify-mode-pill");
    this.headingEl = document.getElementById("license-gate-heading");
    this.subEl = document.getElementById("license-gate-sub");
    this.formsWrap = document.getElementById("verify-forms-wrap");
    this.tabActivate = document.getElementById("gate-tab-activate");
    this.tabRecover = document.getElementById("gate-tab-recover");
    this.activateForm = document.getElementById("license-activate-form");
    this.codeInput = document.getElementById("license-code-input");
    this.activateBtn = document.getElementById("license-activate-btn");
    this.recoverForm = document.getElementById("license-recover-form");
    this.recoverCodeInput = document.getElementById("recover-license-input");
    this.recoverKeyInput = document.getElementById("recover-key-input");
    this.recoverBtn = document.getElementById("license-recover-btn");
    this.errorEl = document.getElementById("license-gate-error");
  }

  studioTargetUrl() {
    if (this.urlToken) {
      return `/customer/${encodeURIComponent(this.urlToken)}/studio`;
    }
    return `/studio?license=${encodeURIComponent(this.licenseId || "")}`;
  }

  bindEvents() {
    const switchTab = (mode) => {
      const isAct = mode === "activate";
      this.tabActivate?.classList.toggle("is-active", isAct);
      this.tabRecover?.classList.toggle("is-active", !isAct);
      if (this.activateForm) this.activateForm.hidden = !isAct;
      if (this.recoverForm) this.recoverForm.hidden = isAct;
      if (this.errorEl) this.errorEl.hidden = true;
    };
    this.tabActivate?.addEventListener("click", () => switchTab("activate"));
    this.tabRecover?.addEventListener("click", () => switchTab("recover"));

    this.activateForm?.addEventListener("submit", async (e) => {
      e.preventDefault();
      this.errorEl.hidden = true;
      this.activateBtn.disabled = true;
      try {
        const res = await fetch("/api/license/activate", {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            urlToken: this.urlToken || null,
            licenseId: this.licenseId || null,
            licenseCode: this.codeInput.value.trim(),
          }),
        });
        const json = await res.json();
        if (!res.ok || !json.ok || !json.authenticated) {
          this.errorEl.textContent = (json.errors || ["Invalid customer access code for this link."]).join(" ");
          this.errorEl.hidden = false;
          return;
        }
        if (json.recoveryCode) {
          try {
            sessionStorage.setItem("olw_pending_recovery_key", json.recoveryCode);
          } catch {}
        }
        window.location.replace(this.studioTargetUrl());
      } catch {
        this.errorEl.textContent = "Unable to verify your access code right now.";
        this.errorEl.hidden = false;
      } finally {
        this.activateBtn.disabled = false;
      }
    });

    this.recoverForm?.addEventListener("submit", async (e) => {
      e.preventDefault();
      this.errorEl.hidden = true;
      this.recoverBtn.disabled = true;
      try {
        const res = await fetch("/api/license/recover", {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            urlToken: this.urlToken || null,
            licenseId: this.licenseId || null,
            licenseCode: this.recoverCodeInput.value.trim(),
            recoveryCode: this.recoverKeyInput.value.trim(),
          }),
        });
        const json = await res.json();
        if (!res.ok || !json.ok || !json.authenticated) {
          this.errorEl.textContent = (json.errors || ["Invalid session recovery credentials."]).join(" ");
          this.errorEl.hidden = false;
          return;
        }
        if (json.recoveryCode) {
          try {
            sessionStorage.setItem("olw_pending_recovery_key", json.recoveryCode);
          } catch {}
        }
        window.location.replace(this.studioTargetUrl());
      } catch {
        this.errorEl.textContent = "Unable to recover session right now.";
        this.errorEl.hidden = false;
      } finally {
        this.recoverBtn.disabled = false;
      }
    });
  }

  async verifyLinkOnLoad() {
    if (!this.urlToken && !this.licenseId) {
      this.modePill.textContent = "Invalid Link";
      this.headingEl.textContent = "Customer Link Required";
      this.subEl.textContent = "Open the exact private customer link provided by your administrator.";
      this.formsWrap.hidden = true;
      return;
    }

    try {
      const q = this.urlToken
        ? `token=${encodeURIComponent(this.urlToken)}`
        : `license=${encodeURIComponent(this.licenseId)}`;
      const res = await fetch(`/api/license/session?${q}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      const json = await res.json();

      if (json?.authenticated && json?.license) {
        window.location.replace(this.studioTargetUrl());
        return;
      }

      if (json?.lookupError) {
        this.modePill.textContent = "Server Notice";
        this.headingEl.textContent = "Unable to Verify Customer Link";
        this.subEl.textContent = json.lookupError;
        this.formsWrap.hidden = true;
        return;
      }

      if (!json?.targetLicense) {
        this.modePill.textContent = "Link Invalid";
        this.headingEl.textContent = "Customer Link Not Found";
        this.subEl.textContent = "This customer link does not exist or has been removed. Contact your administrator.";
        this.formsWrap.hidden = true;
        return;
      }

      const blockedStatuses = ["disabled", "revoked", "suspended", "expired"];
      if (blockedStatuses.includes(json.targetLicense.activationStatus)) {
        this.modePill.textContent = json.targetLicense.activationStatus.toUpperCase();
        const label =
          json.targetLicense.activationStatus.charAt(0).toUpperCase() +
          json.targetLicense.activationStatus.slice(1);
        this.headingEl.textContent = `License ${label}`;
        this.subEl.textContent = `This license is ${json.targetLicense.activationStatus}. Contact your administrator for assistance.`;
        this.formsWrap.hidden = true;
        return;
      }

      this.modePill.textContent = "Code Required";
      this.headingEl.textContent = `Welcome, ${json.targetLicense.customerName || "Customer"}`;
      this.subEl.textContent = `Enter your private access code (${json.targetLicense.codePrefix}) to unlock your birthday customization studio.`;
      this.formsWrap.hidden = false;
    } catch {
      this.modePill.textContent = "Server Offline";
      this.subEl.textContent = "Unable to reach verification server. Please refresh cleanly.";
    }
  }
}

window.addEventListener("DOMContentLoaded", () => {
  new CustomerVerifyController();
});
