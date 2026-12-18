import {
  getAdminAuthHeaders,
  logoutAdminSession,
  subscribeAdminAuthState,
  verifyAdminServerSession,
} from "./adminAuthClient.js";

class AdminConsoleController {
  constructor() {
    this.licenses = [];
    this.sessionUrls = new Map();
    this.searchTerm = "";
    this.expandedHistoryIds = new Set();
    this.expandedDeviceIds = new Set();
    this.isCreating = false;
    this.isLoadingSession = true;
    this.isRedirecting = false;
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

  async adminFetch(url, options = {}) {
    const authHeaders = await getAdminAuthHeaders();
    return fetch(url, {
      credentials: "same-origin",
      cache: "no-store",
      ...options,
      headers: {
        ...authHeaders,
        ...(options.headers || {}),
      },
    });
  }
  async copyText(text, btnEl) {
    if (!text) return;
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied && typeof document !== "undefined") {
      try {
        const tmp = document.createElement("textarea");
        tmp.value = text;
        tmp.setAttribute("readonly", "");
        tmp.style.position = "fixed";
        tmp.style.opacity = "0";
        document.body.appendChild(tmp);
        tmp.select();
        document.execCommand("copy");
        tmp.remove();
      } catch {}
    }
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
      this.logoutBtn.disabled = true;
      await logoutAdminSession();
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
        const res = await this.adminFetch("/api/admin/licenses", {
          method: "POST",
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

        if (res.status === 401 || res.status === 403) {
          await logoutAdminSession();
          this.showLogin();
          return;
        }
        if (!res.ok || !json?.ok || !json.license?.customerUrl || !json.license?.accessCode) {
          this.createError.textContent =
            (json?.errors || []).join(" ") || `Failed to generate license (HTTP ${res.status}).`;
          this.createError.hidden = false;
          return;
        }

        this.sessionUrls.set(json.license.id, json.license.customerUrl);
        this.licenses = [json.license, ...this.licenses.filter((l) => l.id !== json.license.id)];
        this.renderTable();
        this.displayIssuedCard(json.license, "Customer license generated and saved successfully");
        this.customerNameInput.value = "";
        await this.refreshLicenses().catch(() => {});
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

      const devicesBtn = e.target.closest("[data-toggle-devices]");
      if (devicesBtn) {
        const id = devicesBtn.getAttribute("data-toggle-devices");
        if (this.expandedDeviceIds.has(id)) this.expandedDeviceIds.delete(id);
        else this.expandedDeviceIds.add(id);
        this.renderTable();
        return;
      }

      const revokeDeviceBtn = e.target.closest("[data-revoke-device-id]");
      if (revokeDeviceBtn) {
        const licenseId = revokeDeviceBtn.getAttribute("data-license-id");
        const sessionId = revokeDeviceBtn.getAttribute("data-revoke-device-id");
        this.createError.hidden = true;
        revokeDeviceBtn.disabled = true;
        try {
          const res = await this.adminFetch("/api/admin/licenses?action=revoke-device", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ licenseId, sessionId }),
          });
          const json = await res.json().catch(() => ({}));
          if (res.status === 401 || res.status === 403) {
            await logoutAdminSession();
            this.showLogin();
            return;
          }
          if (!res.ok || !json.ok) {
            this.createError.textContent = (json.errors || ["Could not revoke device session."]).join(" ");
            this.createError.hidden = false;
            return;
          }
          await this.refreshLicenses().catch(() => {});
        } catch (err) {
          this.createError.textContent = `Could not revoke device session: ${err?.message || "network error"}`;
          this.createError.hidden = false;
        } finally {
          revokeDeviceBtn.disabled = false;
        }
        return;
      }

      const reissueBtn = e.target.closest("[data-reissue-id]");
      if (reissueBtn) {
        const licenseId = reissueBtn.getAttribute("data-reissue-id");
        this.createError.hidden = true;
        reissueBtn.disabled = true;
        try {
          const res = await this.adminFetch("/api/admin/licenses?action=reissue", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ licenseId }),
          });
          const json = await res.json().catch(() => ({}));
          if (res.status === 401 || res.status === 403) {
            await logoutAdminSession();
            this.showLogin();
            return;
          }
          if (!res.ok || !json.ok) {
            this.createError.textContent = (json.errors || ["Could not issue replacement code."]).join(" ");
            this.createError.hidden = false;
            return;
          }
          this.displayIssuedCard(json.license, "Replacement access code issued (previous code invalidated)");
          await this.refreshLicenses().catch(() => {});
        } catch (err) {
          this.createError.textContent = `Could not issue replacement code: ${err?.message || "network error"}`;
          this.createError.hidden = false;
        } finally {
          reissueBtn.disabled = false;
        }
        return;
      }

      const actionBtn = e.target.closest("[data-license-action]");
      if (actionBtn) {
        const licenseId = actionBtn.getAttribute("data-license-id");
        const activationStatus = actionBtn.getAttribute("data-license-action");
        this.createError.hidden = true;
        actionBtn.disabled = true;
        try {
          const res = await this.adminFetch("/api/admin/licenses", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ licenseId, activationStatus }),
          });
          const json = await res.json().catch(() => ({}));
          if (res.status === 401 || res.status === 403) {
            await logoutAdminSession();
            this.showLogin();
            return;
          }
          if (!res.ok || !json.ok) {
            this.createError.textContent = (json.errors || ["Could not update license status."]).join(" ");
            this.createError.hidden = false;
            return;
          }
          await this.refreshLicenses().catch(() => {});
        } catch (err) {
          this.createError.textContent = `Could not update license status: ${err?.message || "network error"}`;
          this.createError.hidden = false;
        } finally {
          actionBtn.disabled = false;
        }
      }
    });
  }

  displayIssuedCard(license, headline) {
    this.resultBannerTitle.textContent = headline;
    this.issuedCustomerName.textContent = license.customerName || license.customerLabel || "Customer";
    this.issuedCustomerUrl.value =
      license.customerUrl || this.sessionUrls.get(license.id) || license.customerUrlHint || "";
    this.issuedAccessCode.value = license.accessCode || "";
    this.issuedMaxGen.textContent = String(license.maxGenerations);
    this.issuedUsedGen.textContent = String(license.generationsUsed);
    this.issuedRemGen.textContent = String(license.generationsRemaining);
    this.issuedBanner.hidden = false;
    this.issuedBanner.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  }

  async checkSession() {
    this.isLoadingSession = true;
    if (this.statusPill) this.statusPill.textContent = "Verifying Admin…";
    try {
      const state = await verifyAdminServerSession();
      if (state.authenticated) {
        this.showAuthenticated(state.licenses || [], state.dbWarning || null);
        await subscribeAdminAuthState(async (event) => {
          if (this.isLoadingSession || this.isRedirecting) return;
          if (event === "SIGNED_OUT") {
            await fetch("/api/admin/licenses?action=logout", {
              method: "POST",
              credentials: "same-origin",
              cache: "no-store",
            }).catch(() => {});
            this.showLogin();
          }
        });
        return;
      }

      if (state.ok && !state.authenticated) {
        await logoutAdminSession();
        this.showLogin();
        return;
      }

      if (this.loginError) {
        this.loginError.textContent = state.error || "Unable to verify administrator session.";
        this.loginError.hidden = false;
      }
    } catch {
      if (this.loginError) {
        this.loginError.textContent = "Unable to connect to authentication server.";
        this.loginError.hidden = false;
      }
    } finally {
      this.isLoadingSession = false;
    }
  }

  async refreshLicenses() {
    const res = await this.adminFetch("/api/admin/licenses");
    if (res.status === 401 || res.status === 403) {
      await logoutAdminSession();
      this.showLogin();
      return;
    }
    const json = await res.json();
    if (res.ok && json && json.authenticated === false) {
      await logoutAdminSession();
      this.showLogin();
      return;
    }
    if (!res.ok || !json?.authenticated) {
      if (this.createError) {
        this.createError.textContent = (json?.errors || ["Could not refresh customer licenses."]).join(" ");
        this.createError.hidden = false;
      }
      return;
    }
    this.showAuthenticated(json.licenses || [], json.dbWarning || null);
  }

  showLogin() {
    if (this.isRedirecting) return;
    this.statusPill.textContent = "Redirecting…";
    this.logoutBtn.hidden = true;
    this.workspaceSection.hidden = true;
    this.loginSection.hidden = false;
    if (window.location.pathname !== "/") {
      this.isRedirecting = true;
      window.location.replace("/");
    }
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
      emptyTr.innerHTML = `<td colspan="8" class="panel-sub" style="padding:18px 10px;">No customer licenses found yet.</td>`;
      this.tableBody.appendChild(emptyTr);
      return;
    }

    for (const lic of filtered) {
      const tr = document.createElement("tr");
      const sites = Array.isArray(lic.websites) ? lic.websites : [];
      const devices = Array.isArray(lic.deviceSessions) ? lic.deviceSessions : [];
      const activeDevices = Number(lic.activeDevicesCount ?? devices.filter((d) => d.isActive).length ?? 0);
      const maxDevices = Number(lic.maxDevices || 2);
      const isRevokedOrDisabled = ["disabled", "revoked", "suspended", "expired"].includes(lic.activationStatus);

      const tdCustomer = document.createElement("td");
      tdCustomer.innerHTML = `<strong></strong><div class="license-meta-line"></div>`;
      tdCustomer.querySelector("strong").textContent = lic.customerName || "Customer";
      tdCustomer.querySelector(".license-meta-line").textContent = `${lic.codePrefix} · ${new Date(lic.createdAt).toLocaleDateString()}`;

      const tdLink = document.createElement("td");
      const activeUrl = lic.customerUrl || this.sessionUrls.get(lic.id) || null;
      const linkCode = document.createElement("code");
      linkCode.className = "table-url-preview";
      linkCode.textContent = activeUrl || lic.customerUrlHint || "Issued (hashed)";
      tdLink.append(linkCode);
      if (activeUrl) {
        const copyLinkBtn = document.createElement("button");
        copyLinkBtn.type = "button";
        copyLinkBtn.className = "btn-mini btn-mini--gold";
        copyLinkBtn.setAttribute("data-copy-url", activeUrl);
        copyLinkBtn.textContent = "Copy Link";
        tdLink.append(" ", copyLinkBtn);
      }

      const tdMax = document.createElement("td");
      tdMax.textContent = String(lic.maxGenerations);

      const tdUsed = document.createElement("td");
      tdUsed.textContent = String(lic.generationsUsed);

      const tdRem = document.createElement("td");
      tdRem.textContent = String(lic.generationsRemaining);

      const tdDevices = document.createElement("td");
      tdDevices.innerHTML = `<span class="device-count-pill">${activeDevices} / ${maxDevices}</span>`;

      const tdStatus = document.createElement("td");
      tdStatus.innerHTML = `<span class="status-badge status-badge--${lic.activationStatus}"></span>`;
      tdStatus.querySelector("span").textContent = lic.activationStatus.toUpperCase();

      const tdActions = document.createElement("td");
      tdActions.className = "admin-actions";
      tdActions.innerHTML = `
        <button type="button" class="btn-mini btn-mini--gold" data-reissue-id="${lic.id}">New Code</button>
        <button type="button" class="btn-mini" data-toggle-devices="${lic.id}">Devices (${activeDevices}/${maxDevices})</button>
        <button type="button" class="btn-mini" data-toggle-history="${lic.id}">History (${sites.length})</button>
        ${
          isRevokedOrDisabled
            ? `<button type="button" class="btn-mini btn-mini--gold" data-license-id="${lic.id}" data-license-action="active">Enable</button>`
            : `<button type="button" class="btn-mini" data-license-id="${lic.id}" data-license-action="disabled">Disable</button>
               <button type="button" class="btn-mini btn-mini--danger" data-license-id="${lic.id}" data-license-action="revoked">Revoke</button>`
        }
      `;

      tr.append(tdCustomer, tdLink, tdMax, tdUsed, tdRem, tdDevices, tdStatus, tdActions);
      this.tableBody.appendChild(tr);

      if (this.expandedDeviceIds.has(lic.id)) {
        const devTr = document.createElement("tr");
        const devTd = document.createElement("td");
        devTd.colSpan = 8;
        devTd.className = "history-drawer-cell";
        if (!devices.length) {
          devTd.innerHTML = `<span class="panel-sub">No active or recent device sessions recorded for this license (${activeDevices} / ${maxDevices} used).</span>`;
        } else {
          const wrap = document.createElement("div");
          wrap.className = "device-sessions-grid";
          for (const d of devices) {
            const chip = document.createElement("div");
            chip.className = "device-session-chip";
            const lastSeen = d.lastActiveAt ? new Date(d.lastActiveAt).toLocaleString() : "—";
            chip.innerHTML = `
              <div class="device-session-meta">
                <strong></strong>
                <span>Last active: ${lastSeen} · Status: ${d.isActive ? "ACTIVE" : "REVOKED"}</span>
              </div>
              ${
                d.isActive
                  ? `<button type="button" class="btn-mini btn-mini--danger" data-license-id="${lic.id}" data-revoke-device-id="${d.sessionId}">Revoke Device</button>`
                  : ""
              }
            `;
            chip.querySelector("strong").textContent = d.deviceLabel || "Authorized Browser";
            wrap.appendChild(chip);
          }
          devTd.appendChild(wrap);
        }
        devTr.appendChild(devTd);
        this.tableBody.appendChild(devTr);
      }

      if (this.expandedHistoryIds.has(lic.id)) {
        const histTr = document.createElement("tr");
        const histTd = document.createElement("td");
        histTd.colSpan = 8;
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
