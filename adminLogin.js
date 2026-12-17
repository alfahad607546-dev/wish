import {
  getSupabaseAdminClient,
  logoutAdminSession,
  subscribeAdminAuthState,
  verifyAdminServerSession,
  waitForSupabaseSession,
} from "./adminAuthClient.js";

class AdminLoginController {
  constructor() {
    this.loginForm = document.getElementById("admin-login-form");
    this.emailField = document.getElementById("admin-email-field");
    this.emailInput = document.getElementById("admin-email-input");
    this.passwordInput = document.getElementById("admin-password-input");
    this.loginBtn = document.getElementById("admin-login-btn");
    this.loginError = document.getElementById("admin-login-error");
    this.statusPill = document.getElementById("admin-status-pill");
    this.authMode = "supabase";
    this.supabaseClient = null;
    this.isCheckingInitialSession = true;
    this.isSubmittingLogin = false;
    this.isRedirecting = false;
    this.bindEvents();
    this.initAuth();
  }

  showError(msg) {
    if (!this.loginError) return;
    this.loginError.textContent = msg;
    this.loginError.hidden = false;
  }

  navigateToDashboard() {
    if (this.isRedirecting || window.location.pathname === "/admin") return;
    this.isRedirecting = true;
    if (this.statusPill) this.statusPill.textContent = "Redirecting…";
    window.location.replace("/admin");
  }

  async initAuth() {
    this.isCheckingInitialSession = true;
    if (this.statusPill) this.statusPill.textContent = "Checking Session…";
    try {
      const state = await verifyAdminServerSession();
      this.supabaseClient = state.client;
      this.authMode = state.authMode;

      await subscribeAdminAuthState(async (event, session) => {
        if (this.isCheckingInitialSession || this.isSubmittingLogin || this.isRedirecting) return;
        if (event === "SIGNED_IN" && session?.access_token) {
          const check = await verifyAdminServerSession();
          if (check.authenticated) {
            this.navigateToDashboard();
          }
        }
      });

      if (state.authenticated) {
        this.navigateToDashboard();
        return;
      }

      if ((state.code === "ADMIN_ROLE_REQUIRED" || state.code === "SUPABASE_CONFIG_MISSING" || !state.ok) && state.error) {
        if (state.code === "ADMIN_ROLE_REQUIRED") {
          await logoutAdminSession();
        }
        this.showError(state.error);
      }
      if (this.statusPill && !this.isRedirecting) {
        this.statusPill.textContent = "Admin Sign In";
      }
    } catch {
      if (this.statusPill) this.statusPill.textContent = "Admin Sign In";
    } finally {
      this.isCheckingInitialSession = false;
    }
  }

  bindEvents() {
    this.loginForm?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (this.isSubmittingLogin || this.isRedirecting) return;
      if (this.loginError) this.loginError.hidden = true;
      if (this.loginBtn) this.loginBtn.disabled = true;
      this.isSubmittingLogin = true;

      try {
        const email = String(this.emailInput?.value || "").trim();
        const password = String(this.passwordInput?.value || "");

        if (!this.supabaseClient) {
          const refreshed = await getSupabaseAdminClient();
          this.supabaseClient = refreshed.client;
          this.authMode = refreshed.authMode;
        }

        if (this.supabaseClient) {
          if (!email || !password) {
            this.showError("Please enter both your administrator email and password.");
            return;
          }

          const { data, error } = await this.supabaseClient.auth.signInWithPassword({ email, password });
          if (error) {
            this.showError(error.message || "Invalid email or password.");
            return;
          }

          const returnedToken = data?.session?.access_token;
          if (!returnedToken) {
            this.showError("Authentication succeeded without an active session. Please try again.");
            return;
          }

          // Wait for Supabase Auth session persistence to settle before navigating
          const persistedSession = await waitForSupabaseSession(this.supabaseClient, {
            expectedToken: returnedToken,
            timeoutMs: 2500,
          });
          const accessToken = persistedSession?.access_token || returnedToken;

          const res = await fetch("/api/admin/licenses?action=login", {
            method: "POST",
            credentials: "same-origin",
            cache: "no-store",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${accessToken}`,
            },
            body: JSON.stringify({ accessToken }),
          });
          const json = await res.json();
          if (!res.ok || !json.ok || !json.authenticated) {
            await logoutAdminSession();
            this.showError((json.errors || ["Access denied: administrator role required."]).join(" "));
            return;
          }

          if (this.passwordInput) this.passwordInput.value = "";
          this.navigateToDashboard();
          return;
        }

        // Offline local mock fallback when Supabase is not configured in env
        if (!password) {
          this.showError("Please enter your administrator credentials.");
          return;
        }
        const res = await fetch("/api/admin/licenses?action=login", {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ secret: password }),
        });
        const json = await res.json();
        if (!res.ok || !json.ok || !json.authenticated) {
          this.showError((json.errors || ["Invalid administrator credentials."]).join(" "));
          return;
        }
        if (this.passwordInput) this.passwordInput.value = "";
        this.navigateToDashboard();
      } catch {
        this.showError("Unable to connect to authentication service. Please try again.");
      } finally {
        this.isSubmittingLogin = false;
        if (this.loginBtn && !this.isRedirecting) this.loginBtn.disabled = false;
      }
    });
  }
}

window.addEventListener("DOMContentLoaded", () => {
  new AdminLoginController();
});
