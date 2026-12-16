class AdminConsoleController {
  constructor() {
    this.licenses = [];
    this.searchTerm = "";
    this.expandedHistoryIds = new Set();
    this.isCreating = false;
    this.cacheDom();
    this.bindEvents();
    this.checkSession();
  }

  cacheDom() {
    this.statusPill = document.getElementById("admin-status-pill");
    this.logoutBtn = document.getElementById("admin-logout-btn");
    this.loginSection = document.getElementById("admin-login-section");
    this.workspaceSection = document.getElementById("admin-workspace");
    this.loginForm = document.getElementById("admin-login-form");
    this.passcodeInput = document.getElementById("admin-passcode-input");
    this.loginBtn = document.getElementById("admin-login-btn");
    this.loginError = document.getElementById("admin-login-error");

    this.createForm = document.getElementById("create-license-form");
    this.customerNameInput = document.getElementById("lic-customer-name");
    this.maxGenInput = document.getElementById("lic-max-gen");
    this.createBtn = document.getElementById("create-license-btn");
    this.createError = document.getElementById("create-license-error");

    this.issuedBanner = document.getElementById("newly-issued-banner");
    this.resultBannerTitle = document.getElementById("result-banner-title");
    this.issuedCustomerName = document.getElementById("issued-customer-name");
    this.issuedCustomerUrl = document.getElementById("issued-customer-url");
    this.issuedAccessCode = document.getElementById("issued-access-code");
    this.issuedMaxGen = document.getElementById("issued-max-gen");
    this.issuedUsedGen = document.getElementById("issued-used-gen");
    this.issuedRemGen = document.getElementById("issued-rem-gen");
    this.copyNewLinkBtn = document.getElementById("copy-new-link-btn");
    this.copyNewCodeBtn = document.getElementById("copy-new-code-btn");

    this.searchInput = document.getElementById("admin-search-input");
    this.refreshBtn = document.getElementById("admin-refresh-btn");
    this.tableBody = document.getElementById("licenses-table-body");
  }

  async copyText(text, btnEl) {
    if (!text) return;
    await navigator.clipboard?.writeText(text).catch(() => {});
    if (btnEl) {
      const prev = btnEl.textContent;
      btnEl.textContent = "Copied ✓";
      setTimeout(() => {
        btnEl.textContent = prev;
      }, 1500);
    }
  }

  bindEvents() {
    this.loginForm?.addEventListener("submit", async (e) => {
      e.preventDefault();
      this.loginError.hidden = true;
      this.loginBtn.disabled = true;
      try {
        const res = await fetch("/api/admin/licenses?action=login", {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ secret: this.passcodeInput.value }),
        });
        const json = await res.json();
        if (!res.ok || !json.ok) {
          this.loginError.textContent = (json.errors || ["Invalid administrator passcode."]).join(" ");
          this.loginError.hidden = false;
          return;
        }
        this.passcodeInput.value = "";
        this.showAuthenticated(json.licenses || [], json.dbWarning || null);
      } catch {
        this.loginError.textContent = "Unable to connect to administrator API.";
        this.loginError.hidden = false;
      } finally {
        this.loginBtn.disabled = false;
      }
    });

    this.logoutBtn?.addEventListener("click", async () => {
      await fetch("/api/admin/licenses?action=logout", { method: "POST", credentials: "same-origin" }).catch(() => {});
      this.showLogin();
    });

    this.createForm?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (this.isCreating) return;
      this.createError.hidden = true;

      const customerName = this.customerNameInput.value.trim();
      const maxGenerations = Number(this.maxGenInput.value);
      if (!customerName) {
        this.createError.textContent = "Customer Name is required.";
        this.createError.hidden = false;
        return;
      }
      if (!Number.isInteger(maxGenerations) || maxGenerations < 1 || maxGenerations > 100) {
        this.createError.textContent = "Maximum Website Generations must be a whole number between 1 and 100.";
        this.createError.hidden = false;
        return;
      }

      this.isCreating = true;
      this.createBtn.disabled = true;
      const origLabel = this.createBtn.textContent;
      this.createBtn.textContent = "Generating…";

      try {
        const clientRequestId =
          typeof crypto?.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
        const res = await fetch("/api/admin/licenses", {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            customerName,
            maxGenerations,
            clientRequestId,
          }),
        });
        const raw = await res.text();
        let json = null;
        try {
          json = raw ? JSON.parse(raw) : null;
        } catch {
          json = null;
        }

        if (res.status === 401) {
          this.showLogin();
          return;
        }
        if (!res.ok || !json?.ok || !json.license?.customerUrl || !json.license?.accessCode) {
          this.createError.textContent =
            (json?.errors || []).join(" ") || `Failed to generate license (HTTP ${res.status}).`;
          this.createError.hidden = false;
          return;
        }

        this.displayIssuedCard(json.license, "Customer license generated and saved successfully");
        this.customerNameInput.value = "";
        await this.refreshLicenses();
      } catch (err) {
        this.createError.textContent = `Network or server error: ${err?.message || "Could not reach backend."}`;
        this.createError.hidden = false;
      } finally {
        this.isCreating = false;
        this.createBtn.disabled = false;
        this.createBtn.textContent = origLabel;
      }
    });

    this.copyNewLinkBtn?.addEventListener("click", () => {
      this.copyText(this.issuedCustomerUrl.value, this.copyNewLinkBtn);
    });
    this.copyNewCodeBtn?.addEventListener("click", () => {
      this.copyText(this.issuedAccessCode.value, this.copyNewCodeBtn);
    });

    this.searchInput?.addEventListener("input", () => {
      this.searchTerm = this.searchInput.value.trim().toLowerCase();
      this.renderTable();
    });

    this.refreshBtn?.addEventListener("click", () => this.refreshLicenses());

    this.tableBody?.addEventListener("click", async (e) => {
      const copyUrlBtn = e.target.closest("[data-copy-url]");
      if (copyUrlBtn) {
        await this.copyText(copyUrlBtn.getAttribute("data-copy-url"), copyUrlBtn);
        return;
      }

      const historyBtn = e.target.closest("[data-toggle-history]");
      if (historyBtn) {
        const id = historyBtn.getAttribute("data-toggle-history");
        if (this.expandedHistoryIds.has(id)) this.expandedHistoryIds.delete(id);
        else this.expandedHistoryIds.add(id);
        this.renderTable();
        return;
      }

      const reissueBtn = e.target.closest("[data-reissue-id]");
      if (reissueBtn) {
        const licenseId = reissueBtn.getAttribute("data-reissue-id");
        reissueBtn.disabled = true;
        try {
          const res = await fetch("/api/admin/licenses?action=reissue", {
            method: "POST",
            credentials: "same-origin",
            cache: "no-store",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ licenseId }),
          });
          const json = await res.json();
          if (res.status === 401) {
            this.showLogin();
            return;
          }
          if (!res.ok || !json.ok) {
            this.createError.textContent = (json.errors || ["Could not issue replacement code."]).join(" ");
            this.createError.hidden = false;
            return;
          }
          this.displayIssuedCard(json.license, "Replacement access code issued (previous code invalidated)");
          await this.refreshLicenses();
        } finally {
          reissueBtn.disabled = false;
        }
        return;
      }

      const actionBtn = e.target.closest("[data-license-action]");
      if (actionBtn) {
        const licenseId = actionBtn.getAttribute("data-license-id");
        const activationStatus = actionBtn.getAttribute("data-license-action");
        actionBtn.disabled = true;
        try {
          const res = await fetch("/api/admin/licenses", {
            method: "PATCH",
            credentials: "same-origin",
            cache: "no-store",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ licenseId, activationStatus }),
          });
          if (res.status === 401) {
            this.showLogin();
            return;
          }
          await this.refreshLicenses();
        } finally {
          actionBtn.disabled = false;
        }
      }
    });
  }

  displayIssuedCard(license, headline) {
    this.resultBannerTitle.textContent = headline;
    this.issuedCustomerName.textContent = license.customerName || license.customerLabel || "Customer";
    this.issuedCustomerUrl.value = license.customerUrl;
    this.issuedAccessCode.value = license.accessCode;
    this.issuedMaxGen.textContent = String(license.maxGenerations);
    this.issuedUsedGen.textContent = String(license.generationsUsed);
    this.issuedRemGen.textContent = String(license.generationsRemaining);
    this.issuedBanner.hidden = false;
    this.issuedBanner.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  }

  async checkSession() {
    try {
      const res = await fetch("/api/admin/licenses", { credentials: "same-origin", cache: "no-store" });
      const json = await res.json();
      if (json.authenticated) {
        this.showAuthenticated(json.licenses || []);
      } else {
        this.showLogin();
      }
    } catch {
      this.showLogin();
    }
  }

  async refreshLicenses() {
    const res = await fetch("/api/admin/licenses", { credentials: "same-origin", cache: "no-store" });
    const json = await res.json();
    if (!json.authenticated) {
      this.showLogin();
      return;
    }
    this.showAuthenticated(json.licenses || []);
  }

  showLogin() {
    this.statusPill.textContent = "Admin Sign In";
    this.logoutBtn.hidden = true;
    this.workspaceSection.hidden = true;
    this.loginSection.hidden = false;
  }

  showAuthenticated(licenses, dbWarning = null) {
    this.licenses = Array.isArray(licenses) ? licenses : [];
    this.statusPill.textContent = "Admin Active";
    this.logoutBtn.hidden = false;
    this.loginSection.hidden = true;
    this.workspaceSection.hidden = false;
    if (dbWarning && this.createError) {
      this.createError.textContent = dbWarning;
      this.createError.hidden = false;
    }
    this.renderTable();
  }

  renderTable() {
    const filtered = this.licenses.filter((lic) => {
      if (!this.searchTerm) return true;
      const hay = [
        lic.id,
        lic.customerName,
        lic.customerUrl,
        lic.codePrefix,
        lic.activationStatus,
        ...(lic.websites || []).map((w) => `${w.publicSlug} ${w.displayName}`),
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(this.searchTerm);
    });

    this.tableBody.innerHTML = "";
    if (!filtered.length) {
      const emptyTr = document.createElement("tr");
      emptyTr.innerHTML = `<td colspan="7" class="panel-sub" style="padding:18px 10px;">No customer licenses found yet.</td>`;
      this.tableBody.appendChild(emptyTr);
      return;
    }

    for (const lic of filtered) {
      const tr = document.createElement("tr");
      const sites = Array.isArray(lic.websites) ? lic.websites : [];
      const isRevokedOrDisabled = lic.activationStatus === "disabled" || lic.activationStatus === "revoked";

      const tdCustomer = document.createElement("td");
      tdCustomer.innerHTML = `<strong></strong><div class="license-meta-line"></div>`;
      tdCustomer.querySelector("strong").textContent = lic.customerName || "Customer";
      tdCustomer.querySelector(".license-meta-line").textContent = `${lic.codePrefix} · ${new Date(lic.createdAt).toLocaleDateString()}`;

      const tdLink = document.createElement("td");
      const linkCode = document.createElement("code");
      linkCode.className = "table-url-preview";
      linkCode.textContent = lic.customerUrl;
      const copyLinkBtn = document.createElement("button");
      copyLinkBtn.type = "button";
      copyLinkBtn.className = "btn-mini btn-mini--gold";
      copyLinkBtn.setAttribute("data-copy-url", lic.customerUrl);
      copyLinkBtn.textContent = "Copy Link";
      tdLink.append(linkCode, " ", copyLinkBtn);

      const tdMax = document.createElement("td");
      tdMax.textContent = String(lic.maxGenerations);

      const tdUsed = document.createElement("td");
      tdUsed.textContent = String(lic.generationsUsed);

      const tdRem = document.createElement("td");
      tdRem.textContent = String(lic.generationsRemaining);

      const tdStatus = document.createElement("td");
      tdStatus.innerHTML = `<span class="status-badge status-badge--${lic.activationStatus}"></span>`;
      tdStatus.querySelector("span").textContent = lic.activationStatus.toUpperCase();

      const tdActions = document.createElement("td");
      tdActions.className = "admin-actions";
      tdActions.innerHTML = `
        <button type="button" class="btn-mini btn-mini--gold" data-reissue-id="${lic.id}">New Code</button>
        <button type="button" class="btn-mini" data-toggle-history="${lic.id}">History (${sites.length})</button>
        ${
          isRevokedOrDisabled
            ? `<button type="button" class="btn-mini btn-mini--gold" data-license-id="${lic.id}" data-license-action="active">Enable</button>`
            : `<button type="button" class="btn-mini" data-license-id="${lic.id}" data-license-action="disabled">Disable</button>
               <button type="button" class="btn-mini btn-mini--danger" data-license-id="${lic.id}" data-license-action="revoked">Revoke</button>`
        }
      `;

      tr.append(tdCustomer, tdLink, tdMax, tdUsed, tdRem, tdStatus, tdActions);
      this.tableBody.appendChild(tr);

      if (this.expandedHistoryIds.has(lic.id)) {
        const histTr = document.createElement("tr");
        const histTd = document.createElement("td");
        histTd.colSpan = 7;
        histTd.className = "history-drawer-cell";
        if (!sites.length) {
          histTd.innerHTML = `<span class="panel-sub">No permanent websites generated yet for this customer.</span>`;
        } else {
          const wrap = document.createElement("div");
          wrap.className = "license-websites-box";
          wrap.style.borderTop = "none";
          wrap.style.marginTop = "0";
          wrap.style.paddingTop = "0";
          for (const s of sites) {
            const chip = document.createElement("div");
            chip.className = "generated-site-chip";
            const a = document.createElement("a");
            a.href = s.publicUrl;
            a.target = "_blank";
            a.rel = "noopener";
            a.textContent = `Gen #${s.generationNumber}: ${s.displayName || "Website"} (${s.publicSlug}) ↗`;
            chip.appendChild(a);
            wrap.appendChild(chip);
          }
          histTd.appendChild(wrap);
        }
        histTr.appendChild(histTd);
        this.tableBody.appendChild(histTr);
      }
    }
  }
}

window.addEventListener("DOMContentLoaded", () => {
  new AdminConsoleController();
});
